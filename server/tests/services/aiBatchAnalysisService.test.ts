import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-batch-svc-'));
process.env.DB_PATH = path.join(tmpDir, 'data.db');
process.env.ENCRYPTION_KEY = 'a'.repeat(64);
process.env.API_SECRET = 'test-batch-svc-secret';

const conn = await import('../../src/db/connection.js');
const migrations = await import('../../src/db/migrations.js');
const { config } = await import('../../src/config.js');
const { encrypt } = await import('../../src/services/crypto.js');
const { buildAiRequestTarget } = await import('../../src/services/aiEndpoint.js');
const {
  startBatchAnalysisJob,
  getCurrentBatchAnalysisJob,
  pauseBatchAnalysisJob,
  resumeBatchAnalysisJob,
  stopBatchAnalysisJob,
  resetBatchAnalysisJobsForTest,
  BatchAnalysisConflictError,
  BatchAnalysisValidationError,
  UpstreamRateLimitError,
  RateLimitCoordinator,
  parseRepositoryAIResponse,
  parseRetryAfterHeaderMs,
} = await import('../../src/services/aiBatchAnalysisService.js');

function seedAiConfig(profileId = 'default', id = 'ai-1'): void {
  conn.runWithProfileDb(profileId, () => {
    const db = conn.getDb();
    db.prepare(`
      INSERT OR REPLACE INTO ai_configs (id, name, api_type, base_url, api_key_encrypted, model, is_active, concurrency)
      VALUES (?, ?, ?, ?, ?, ?, 1, 2)
    `).run(id, 'Test AI', 'openai', 'https://ai.example.com/v1', encrypt('secret-key', config.encryptionKey), 'gpt-4o-mini');
  });
}

function seedRepo(
  id: number,
  fullName: string,
  options: { categoryLocked?: boolean; customCategory?: string | null; aiSummary?: string | null } = {},
  profileId = 'default',
): void {
  const [owner, name] = fullName.split('/');
  conn.runWithProfileDb(profileId, () => {
    const db = conn.getDb();
    db.prepare(`
      INSERT OR REPLACE INTO repositories (
        id, name, full_name, description, html_url, stargazers_count, language,
        owner_login, owner_avatar_url, topics, ai_summary, custom_category, category_locked, analysis_failed
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
    `).run(
      id,
      name,
      fullName,
      'A helpful repo',
      `https://github.com/${fullName}`,
      100,
      'TypeScript',
      owner,
      `https://github.com/${owner}.png`,
      '[]',
      options.aiSummary ?? null,
      options.customCategory ?? null,
      options.categoryLocked ? 1 : 0,
    );
  });
}

async function waitUntil(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error('Timed out waiting for condition');
}

describe('aiBatchAnalysisService', () => {
  beforeAll(() => {
    const db = conn.getDb();
    migrations.runMigrations(db);
    seedAiConfig('default');
  });

  afterEach(() => {
    resetBatchAnalysisJobsForTest();
    conn.runWithProfileDb('default', () => {
      conn.getDb().prepare('DELETE FROM repositories').run();
    });
  });

  afterAll(() => {
    resetBatchAnalysisJobsForTest();
    conn.closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('parses thinking-tagged JSON and rejects prompt restatement', () => {
    const ok = parseRepositoryAIResponse('<think>reasoning</think>\n```json\n{"summary":"Fast terminal multiplexer","tags":["CLI","Tool"],"platforms":["mac","linux","invalid"]}\n```', 'en');
    expect(ok).toEqual({
      isValid: true,
      summary: 'Fast terminal multiplexer',
      tags: ['CLI', 'Tool'],
      platforms: ['mac', 'linux'],
    });

    const bad = parseRepositoryAIResponse('{"summary":"我们被要求只输出JSON","tags":[],"platforms":[]}', 'zh');
    expect(bad.isValid).toBe(false);
  });

  it('analyzes repositories, persists results per repo, and preserves locked categories', async () => {
    seedRepo(1, 'acme/locked-repo', { categoryLocked: true, customCategory: 'KeepMe' });
    seedRepo(2, 'acme/cli-repo', { categoryLocked: false, customCategory: null });

    const job = startBatchAnalysisJob(
      {
        repositoryIds: [1, 2],
        configId: 'ai-1',
        language: 'zh',
        concurrency: 2,
        categories: [{ id: 'c1', name: '命令行工具', keywords: ['cli'], isCustom: true }],
      },
      'default',
      {
        fetchReadme: async (repo) => `# ${repo.full_name}`,
        invokeAi: async () => JSON.stringify({
          summary: '好用的命令行开发工具',
          tags: ['CLI', '工具'],
          platforms: ['mac', 'linux'],
        }),
        waitMs: async () => undefined,
      },
    );

    await waitUntil(() => getCurrentBatchAnalysisJob('default')?.status === 'completed');
    const done = getCurrentBatchAnalysisJob('default')!;
    expect(done.jobId).toBe(job.jobId);
    expect(done.succeeded).toBe(2);
    expect(done.failed).toBe(0);

    const db = conn.getDb();
    const row1 = db.prepare('SELECT ai_summary, custom_category, category_locked, analysis_failed FROM repositories WHERE id = 1').get() as Record<string, unknown>;
    expect(row1.ai_summary).toBe('好用的命令行开发工具');
    expect(row1.custom_category).toBe('KeepMe');
    expect(row1.category_locked).toBe(1);
    expect(row1.analysis_failed).toBe(0);

    const row2 = db.prepare('SELECT ai_summary, custom_category, analysis_failed FROM repositories WHERE id = 2').get() as Record<string, unknown>;
    expect(row2.ai_summary).toBe('好用的命令行开发工具');
    expect(row2.custom_category).toBe('命令行工具');
    expect(row2.analysis_failed).toBe(0);
  });

  it('retries 429 rate-limit errors and succeeds without marking failure', async () => {
    seedRepo(10, 'acme/rate-limited');
    let calls = 0;

    startBatchAnalysisJob(
      { repositoryIds: [10], configId: 'ai-1', concurrency: 1 },
      'default',
      {
        fetchReadme: async () => 'readme',
        invokeAi: async () => {
          calls += 1;
          if (calls === 1) {
            throw new UpstreamRateLimitError('rate limited', 5);
          }
          return JSON.stringify({ summary: 'Recovered after 429', tags: ['util'], platforms: ['web'] });
        },
        waitMs: async () => undefined,
      },
    );

    await waitUntil(() => getCurrentBatchAnalysisJob('default')?.status === 'completed');
    const done = getCurrentBatchAnalysisJob('default')!;
    expect(calls).toBe(2);
    expect(done.succeeded).toBe(1);
    expect(done.failed).toBe(0);
  });

  it('fails the batch if a worker rejects while handling an error', async () => {
    seedRepo(21, 'acme/first');
    seedRepo(22, 'acme/second');
    startBatchAnalysisJob(
      { repositoryIds: [21, 22], configId: 'ai-1', concurrency: 1 },
      'default',
      {
        fetchReadme: async () => 'readme',
        invokeAi: async () => { throw Object.create(null); },
        waitMs: async () => undefined,
      },
    );

    await waitUntil(() => Boolean(getCurrentBatchAnalysisJob('default')?.finishedAt));
    const job = getCurrentBatchAnalysisJob('default');
    expect(job?.status).toBe('failed');
    expect(job?.completed).toBe(0);
    expect(job?.lastError).toBeTruthy();
  });

  it('supports pause, resume, and stop without marking aborted items as failed', async () => {
    seedRepo(21, 'acme/first');
    seedRepo(22, 'acme/second', { aiSummary: 'existing summary' });

    let startedSecond = false;
    let secondSignal: AbortSignal | undefined;

    const job = startBatchAnalysisJob(
      { repositoryIds: [21, 22], configId: 'ai-1', concurrency: 1 },
      'default',
      {
        fetchReadme: async () => 'readme',
        invokeAi: async (_cfg, messages, _proxy, signal) => {
          if (messages.user.includes('acme/first')) {
            return JSON.stringify({ summary: 'First done', tags: ['a'], platforms: [] });
          }
          startedSecond = true;
          secondSignal = signal;
          return await new Promise<string>((_resolve, reject) => {
            signal.addEventListener('abort', () => {
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            }, { once: true });
          });
        },
        waitMs: async () => undefined,
      },
    );

    await waitUntil(() => startedSecond);
    const paused = pauseBatchAnalysisJob(job.jobId, 'default');
    expect(paused?.status).toBe('paused');

    const resumed = resumeBatchAnalysisJob(job.jobId, 'default');
    expect(resumed?.status).toBe('running');

    const stopped = stopBatchAnalysisJob(job.jobId, 'default');
    expect(stopped?.status).toBe('stopped');
    expect(secondSignal?.aborted).toBe(true);

    await new Promise((r) => setTimeout(r, 30));

    const db = conn.getDb();
    const first = db.prepare('SELECT ai_summary, analysis_failed FROM repositories WHERE id = 21').get() as Record<string, unknown>;
    expect(first.ai_summary).toBe('First done');
    expect(first.analysis_failed).toBe(0);

    const second = db.prepare('SELECT ai_summary, analysis_failed FROM repositories WHERE id = 22').get() as Record<string, unknown>;
    expect(second.ai_summary).toBe('existing summary');
    expect(second.analysis_failed).toBe(0);
  });

  it('rejects concurrent jobs on the same profile while isolating other profiles', () => {
    seedRepo(31, 'acme/repo-default');
    seedRepo(32, 'acme/repo-other', {}, 'p_other');
    seedAiConfig('p_other', 'ai-1');

    const blockForever = async (_cfg: unknown, _m: unknown, _p: unknown, signal: AbortSignal) => new Promise<string>((_res, rej) => {
      signal.addEventListener('abort', () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        rej(err);
      }, { once: true });
    });

    startBatchAnalysisJob({ repositoryIds: [31], configId: 'ai-1' }, 'default', {
      fetchReadme: async () => '',
      invokeAi: blockForever,
    });

    expect(() => startBatchAnalysisJob({ repositoryIds: [31], configId: 'ai-1' }, 'default')).toThrow(BatchAnalysisConflictError);

    const otherJob = startBatchAnalysisJob({ repositoryIds: [32], configId: 'ai-1' }, 'p_other', {
      fetchReadme: async () => '',
      invokeAi: blockForever,
    });
    expect(otherJob.status).toBe('running');
  });

  it('validates missing matching repositories', () => {
    expect(() => startBatchAnalysisJob({ repositoryIds: [9999], configId: 'ai-1' }, 'default')).toThrow(BatchAnalysisValidationError);
  });

  it.each([false, true])('keeps a newer analysis when in-flight work fails=%s', async (fails) => {
    seedRepo(44, 'acme/concurrent-analysis');
    const newerAt = '2026-12-02T11:02:00.000Z';
    startBatchAnalysisJob(
      { repositoryIds: [44], configId: 'ai-1', concurrency: 1 },
      'default',
      {
        fetchReadme: async () => '',
        invokeAi: async () => {
          conn.getDb()
            .prepare('UPDATE repositories SET ai_summary = ?, analyzed_at = ? WHERE id = 44')
            .run('Newer summary', newerAt);
          if (fails) throw new Error('Older analysis failed');
          return JSON.stringify({ summary: 'Older summary', tags: ['CLI'], platforms: ['cli'] });
        },
        waitMs: async () => undefined,
      },
    );
    await waitUntil(() => getCurrentBatchAnalysisJob('default')?.status === 'completed');
    expect(getCurrentBatchAnalysisJob('default')).toMatchObject({ completed: 1, succeeded: 0, failed: 0 });
    expect(conn.getDb().prepare('SELECT ai_summary, analyzed_at, analysis_failed FROM repositories WHERE id = 44').get())
      .toMatchObject({ ai_summary: 'Newer summary', analyzed_at: newerAt, analysis_failed: 0 });
  });

  it('checks live category_locked and empty custom_category before saving auto category', async () => {
    seedRepo(41, 'acme/locked-midway', { categoryLocked: false, customCategory: null });
    seedRepo(42, 'acme/cleared-midway', { categoryLocked: false, customCategory: null });
    seedRepo(43, 'acme/reset-midway', { categoryLocked: false, customCategory: null });

    startBatchAnalysisJob(
      {
        repositoryIds: [41, 42, 43],
        configId: 'ai-1',
        concurrency: 1,
        categories: [{ id: 'c1', name: '命令行工具', keywords: ['cli'], isCustom: true }],
      },
      'default',
      {
        fetchReadme: async () => '',
        invokeAi: async (_cfg, messages) => {
          const db = conn.getDb();
          if (messages.user.includes('acme/locked-midway')) {
            db.prepare('UPDATE repositories SET category_locked = 1, custom_category = ? WHERE id = 41').run('UserLocked');
          } else if (messages.user.includes('acme/cleared-midway')) {
            db.prepare('UPDATE repositories SET category_locked = 0, custom_category = ? WHERE id = 42').run('');
          } else {
            db.prepare('UPDATE repositories SET custom_category = NULL, category_edited_at = ? WHERE id = 43')
              .run('2026-12-02T11:02:00.000Z');
          }
          return JSON.stringify({ summary: 'Updated summary', tags: ['CLI'], platforms: ['cli'] });
        },
        waitMs: async () => undefined,
      },
    );

    await waitUntil(() => getCurrentBatchAnalysisJob('default')?.status === 'completed');
    const db = conn.getDb();
    const row41 = db.prepare('SELECT ai_summary, custom_category, category_locked FROM repositories WHERE id = 41').get() as Record<string, unknown>;
    expect(row41.ai_summary).toBe('Updated summary');
    expect(row41.custom_category).toBe('UserLocked');
    expect(row41.category_locked).toBe(1);

    const row42 = db.prepare('SELECT ai_summary, custom_category FROM repositories WHERE id = 42').get() as Record<string, unknown>;
    expect(row42.ai_summary).toBe('Updated summary');
    expect(row42.custom_category).toBe('');

    const row43 = db.prepare('SELECT ai_summary, custom_category FROM repositories WHERE id = 43').get();
    expect(row43).toMatchObject({ ai_summary: 'Updated summary', custom_category: null });
  });

  it('injects reasoning for openai-compatible in buildAiRequestTarget when non-empty and omits when empty', () => {
    const compat = buildAiRequestTarget({
      apiType: 'openai-compatible',
      baseUrl: 'https://compat.example.com/v1',
      apiKey: 'secret',
      model: 'qwen3-32b',
      reasoningEffort: 'high',
      requestBody: { model: 'qwen3-32b', messages: [] },
    });
    expect(compat.targetUrl).toBe('https://compat.example.com/v1/chat/completions');
    expect(compat.effectiveRequestBody.reasoning).toEqual({ effort: 'high' });

    const compatEmpty = buildAiRequestTarget({
      apiType: 'openai-compatible',
      baseUrl: 'https://compat.example.com/v1',
      apiKey: 'secret',
      model: 'qwen3-32b',
      reasoningEffort: '',
      requestBody: { model: 'qwen3-32b', messages: [] },
    });
    expect(compatEmpty.effectiveRequestBody).not.toHaveProperty('reasoning');

    const compatNull = buildAiRequestTarget({
      apiType: 'openai-compatible',
      baseUrl: 'https://compat.example.com/v1',
      apiKey: 'secret',
      model: 'qwen3-32b',
      reasoningEffort: null,
      requestBody: { model: 'qwen3-32b', messages: [] },
    });
    expect(compatNull.effectiveRequestBody).not.toHaveProperty('reasoning');

    const compatExplicit = buildAiRequestTarget({
      apiType: 'openai-compatible',
      baseUrl: 'https://compat.example.com/v1',
      apiKey: 'secret',
      model: 'qwen3-32b',
      reasoningEffort: 'high',
      requestBody: { model: 'qwen3-32b', messages: [], reasoning: { effort: 'low' } },
    });
    expect(compatExplicit.effectiveRequestBody.reasoning).toEqual({ effort: 'low' });

    const openai = buildAiRequestTarget({
      apiType: 'openai',
      baseUrl: 'https://api.openai.com',
      apiKey: 'secret',
      model: 'gpt-5',
      reasoningEffort: 'medium',
      requestBody: { model: 'gpt-5', messages: [] },
    });
    expect(openai.effectiveRequestBody.reasoning).toEqual({ effort: 'medium' });

    const responses = buildAiRequestTarget({
      apiType: 'openai-responses',
      baseUrl: 'https://api.openai.com',
      apiKey: 'secret',
      model: 'gpt-5',
      reasoningEffort: 'low',
      requestBody: { model: 'gpt-5', input: [] },
    });
    expect(responses.effectiveRequestBody.reasoning).toEqual({ effort: 'low' });

    const deepseekReasoner = buildAiRequestTarget({
      apiType: 'deepseek',
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'secret',
      model: 'deepseek-reasoner',
      reasoningEffort: 'high',
      requestBody: { model: 'deepseek-reasoner', messages: [] },
    });
    expect(deepseekReasoner.effectiveRequestBody).not.toHaveProperty('reasoning');
  });

  it('exits cleanly instead of sticking paused when paused while the last in-flight repo finishes', async () => {
    seedRepo(51, 'acme/last-repo');
    let releaseAi!: () => void;
    let enteredAi = false;

    const job = startBatchAnalysisJob(
      { repositoryIds: [51], configId: 'ai-1', concurrency: 1 },
      'default',
      {
        fetchReadme: async () => '',
        invokeAi: async () => {
          enteredAi = true;
          await new Promise<void>((resolve) => {
            releaseAi = resolve;
          });
          return JSON.stringify({ summary: 'Finished last repo', tags: ['CLI'], platforms: ['cli'] });
        },
        waitMs: async () => undefined,
      },
    );

    await waitUntil(() => enteredAi);
    const paused = pauseBatchAnalysisJob(job.jobId, 'default');
    expect(paused?.status).toBe('paused');

    releaseAi();
    await waitUntil(() => getCurrentBatchAnalysisJob('default')?.status === 'completed');

    expect(getCurrentBatchAnalysisJob('default')).toMatchObject({
      status: 'completed',
      total: 1,
      completed: 1,
      succeeded: 1,
      failed: 0,
    });
  });

  it('does not increment succeeded when a repository row is deleted mid-analysis', async () => {
    seedRepo(52, 'acme/deleted-success');
    seedRepo(53, 'acme/deleted-fail');

    startBatchAnalysisJob(
      { repositoryIds: [52, 53], configId: 'ai-1', concurrency: 1 },
      'default',
      {
        fetchReadme: async () => '',
        invokeAi: async (_cfg, messages) => {
          const db = conn.getDb();
          if (messages.user.includes('acme/deleted-success')) {
            db.prepare('DELETE FROM repositories WHERE id = 52').run();
            return JSON.stringify({ summary: 'Orphaned result', tags: ['CLI'], platforms: ['cli'] });
          }
          db.prepare('DELETE FROM repositories WHERE id = 53').run();
          throw new Error('Deleted repo failure');
        },
        waitMs: async () => undefined,
      },
    );

    await waitUntil(() => getCurrentBatchAnalysisJob('default')?.status === 'completed');
    expect(getCurrentBatchAnalysisJob('default')).toMatchObject({
      status: 'completed',
      total: 2,
      completed: 2,
      succeeded: 0,
      failed: 0,
    });
    expect(conn.getDb().prepare('SELECT id FROM repositories WHERE id IN (52, 53)').all()).toEqual([]);
  });

  it('persists genuine analysis failures for both unanalyzed and previously analyzed repositories', async () => {
    seedRepo(54, 'acme/fail-fresh');
    seedRepo(55, 'acme/fail-reanalyze');
    conn.getDb()
      .prepare('UPDATE repositories SET analyzed_at = ? WHERE id = 55')
      .run('2026-12-01T00:00:00.000Z');

    startBatchAnalysisJob(
      { repositoryIds: [54, 55], configId: 'ai-1', concurrency: 1 },
      'default',
      {
        fetchReadme: async () => '',
        invokeAi: async () => {
          throw new Error('Upstream 500 error');
        },
        waitMs: async () => undefined,
      },
    );

    await waitUntil(() => getCurrentBatchAnalysisJob('default')?.status === 'completed');
    expect(getCurrentBatchAnalysisJob('default')).toMatchObject({
      status: 'completed',
      total: 2,
      completed: 2,
      succeeded: 0,
      failed: 2,
      lastError: 'Upstream 500 error',
    });

    const row54 = conn.getDb().prepare('SELECT analysis_failed, analyzed_at FROM repositories WHERE id = 54').get() as Record<string, unknown>;
    const row55 = conn.getDb().prepare('SELECT analysis_failed, analyzed_at FROM repositories WHERE id = 55').get() as Record<string, unknown>;
    expect(row54.analysis_failed).toBe(1);
    expect(typeof row54.analyzed_at).toBe('string');
    expect(row55.analysis_failed).toBe(1);
    expect(row55.analyzed_at).not.toBe('2026-12-01T00:00:00.000Z');
  });

  it('holds a profile DB reference until all workers exit across completed, failed, and stopped paths', async () => {
    const profileId = 'p_ref_lifecycle';
    seedAiConfig(profileId, 'ai-1');
    seedRepo(61, 'acme/ref-complete', {}, profileId);
    seedRepo(62, 'acme/ref-fail', {}, profileId);
    seedRepo(63, 'acme/ref-stop-1', {}, profileId);
    seedRepo(64, 'acme/ref-stop-2', {}, profileId);

    // 1) Completed path (and held while paused)
    let releaseComplete!: () => void;
    let completeStarted = false;
    const job1 = startBatchAnalysisJob(
      { repositoryIds: [61, 62], configId: 'ai-1', concurrency: 1 },
      profileId,
      {
        fetchReadme: async () => '',
        invokeAi: async (_cfg, messages) => {
          if (messages.user.includes('acme/ref-complete')) {
            completeStarted = true;
            await new Promise<void>((resolve) => {
              releaseComplete = resolve;
            });
          }
          return JSON.stringify({ summary: 'Done', tags: ['CLI'], platforms: ['cli'] });
        },
        waitMs: async () => undefined,
      },
    );

    await waitUntil(() => completeStarted);
    expect(conn.getProfileRefCount(profileId)).toBeGreaterThanOrEqual(1);
    expect(() => conn.deleteProfileDb(profileId)).toThrow(conn.ProfileInUseError);

    pauseBatchAnalysisJob(job1.jobId, profileId);
    releaseComplete();
    await waitUntil(() => getCurrentBatchAnalysisJob(profileId)?.completed === 1);
    // Ref remains held while paused with repo 62 remaining
    expect(getCurrentBatchAnalysisJob(profileId)?.status).toBe('paused');
    expect(conn.getProfileRefCount(profileId)).toBeGreaterThanOrEqual(1);
    expect(() => conn.deleteProfileDb(profileId)).toThrow(conn.ProfileInUseError);

    resumeBatchAnalysisJob(job1.jobId, profileId);
    await waitUntil(() => getCurrentBatchAnalysisJob(profileId)?.status === 'completed');
    expect(conn.getProfileRefCount(profileId)).toBe(0);

    // 2) Failed path
    startBatchAnalysisJob(
      { repositoryIds: [62], configId: 'ai-1', concurrency: 1 },
      profileId,
      {
        fetchReadme: async () => '',
        invokeAi: async () => {
          throw Object.create(null);
        },
        waitMs: async () => undefined,
      },
    );
    await waitUntil(() => getCurrentBatchAnalysisJob(profileId)?.status === 'failed');
    expect(conn.getProfileRefCount(profileId)).toBe(0);

    // 3) Stopped path: ref stays held until unwinding worker exits
    let stopStarted = false;
    let finishUnwind!: () => void;
    const job3 = startBatchAnalysisJob(
      { repositoryIds: [63, 64], configId: 'ai-1', concurrency: 1 },
      profileId,
      {
        fetchReadme: async () => '',
        invokeAi: async () => {
          stopStarted = true;
          await new Promise<void>((resolve) => {
            finishUnwind = resolve;
          });
          return JSON.stringify({ summary: 'Ignored after stop', tags: [], platforms: [] });
        },
        waitMs: async () => undefined,
      },
    );
    await waitUntil(() => stopStarted);
    const stopped = stopBatchAnalysisJob(job3.jobId, profileId);
    expect(stopped?.status).toBe('stopped');
    // Worker is still unwinding inside invokeAi, so ref MUST still be held
    expect(conn.getProfileRefCount(profileId)).toBeGreaterThanOrEqual(1);
    expect(() => conn.deleteProfileDb(profileId)).toThrow(conn.ProfileInUseError);

    finishUnwind();
    await waitUntil(() => conn.getProfileRefCount(profileId) === 0);
    expect(conn.deleteProfileDb(profileId)).toBe(true);
  });

  it.each([false, true])('blocks stale persist (fails=%s) when analysis_reset_at is set mid-job even if analyzed_at started as NULL', async (fails) => {
    seedRepo(71, 'acme/reset-null-start');
    const resetAt = '2026-12-02T11:05:00.000Z';

    startBatchAnalysisJob(
      { repositoryIds: [71], configId: 'ai-1', concurrency: 1 },
      'default',
      {
        fetchReadme: async () => '',
        invokeAi: async () => {
          conn.getDb()
            .prepare('UPDATE repositories SET ai_summary = NULL, analyzed_at = NULL, analysis_failed = 0, analysis_reset_at = ? WHERE id = 71')
            .run(resetAt);
          if (fails) throw new Error('Stale failure after reset');
          return JSON.stringify({ summary: 'Resurrected summary', tags: ['CLI'], platforms: ['cli'] });
        },
        waitMs: async () => undefined,
      },
    );

    await waitUntil(() => getCurrentBatchAnalysisJob('default')?.status === 'completed');
    expect(getCurrentBatchAnalysisJob('default')).toMatchObject({
      status: 'completed',
      total: 1,
      completed: 1,
      succeeded: 0,
      failed: 0,
    });

    const row = conn.getDb()
      .prepare('SELECT ai_summary, analyzed_at, analysis_failed, analysis_reset_at FROM repositories WHERE id = 71')
      .get() as Record<string, unknown>;
    expect(row).toEqual({
      ai_summary: null,
      analyzed_at: null,
      analysis_failed: 0,
      analysis_reset_at: resetAt,
    });
  });

  it('checks pause and abort before README fetch, AI dispatch, and retry dispatches', async () => {
    seedRepo(72, 'acme/pause-before-ai');
    seedRepo(73, 'acme/pause-before-retry');

    // 1) Pause while fetchReadme is in flight -> invokeAi is NOT dispatched; stop wakes waiter without dispatching
    let readmeEntered = false;
    let releaseReadme!: () => void;
    let aiDispatched = 0;

    const job1 = startBatchAnalysisJob(
      { repositoryIds: [72], configId: 'ai-1', concurrency: 1 },
      'default',
      {
        fetchReadme: async () => {
          readmeEntered = true;
          await new Promise<void>((resolve) => {
            releaseReadme = resolve;
          });
          return 'readme-content';
        },
        invokeAi: async () => {
          aiDispatched += 1;
          return JSON.stringify({ summary: 'Should not run', tags: [], platforms: [] });
        },
        waitMs: async () => undefined,
      },
    );

    await waitUntil(() => readmeEntered);
    pauseBatchAnalysisJob(job1.jobId, 'default');
    releaseReadme();
    await new Promise((r) => setTimeout(r, 30));
    expect(aiDispatched).toBe(0);

    stopBatchAnalysisJob(job1.jobId, 'default');
    await waitUntil(() => getCurrentBatchAnalysisJob('default')?.status === 'stopped');
    expect(aiDispatched).toBe(0);

    // 2) Pause while retry backoff waitMs is in flight -> retry is paused, then runs on resume
    let retryWaitEntered = false;
    let releaseRetryWait!: () => void;
    let attempts = 0;

    const job2 = startBatchAnalysisJob(
      { repositoryIds: [73], configId: 'ai-1', concurrency: 1 },
      'default',
      {
        fetchReadme: async () => '',
        invokeAi: async () => {
          attempts += 1;
          if (attempts === 1) {
            throw new Error('transient network error');
          }
          return JSON.stringify({ summary: 'Recovered on resume', tags: ['CLI'], platforms: ['cli'] });
        },
        waitMs: async () => {
          retryWaitEntered = true;
          await new Promise<void>((resolve) => {
            releaseRetryWait = resolve;
          });
        },
      },
    );

    await waitUntil(() => retryWaitEntered);
    pauseBatchAnalysisJob(job2.jobId, 'default');
    releaseRetryWait();
    await new Promise((r) => setTimeout(r, 30));
    expect(attempts).toBe(1);

    resumeBatchAnalysisJob(job2.jobId, 'default');
    await waitUntil(() => getCurrentBatchAnalysisJob('default')?.status === 'completed');
    expect(attempts).toBe(2);
    expect(getCurrentBatchAnalysisJob('default')?.succeeded).toBe(1);
  });

  it('honors upstream Retry-After > 60s up to 30m cap while keeping local backoff capped at 60s', async () => {
    expect(parseRetryAfterHeaderMs({ 'retry-after': '120' })).toBe(120000);
    expect(parseRetryAfterHeaderMs({ 'retry-after': '999999' })).toBe(30 * 60 * 1000);

    const realDateNow = Date.now.bind(Date);
    let fakeNow = Date.UTC(2026, 11, 7, 10, 0, 0);
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => fakeNow);

    try {
      // Local backoff without Retry-After remains capped at 60s
      const coordinator = new RateLimitCoordinator(0);
      coordinator.notifyRateLimit(undefined, 180000);
      expect(coordinator.getCooldownRemainingMs()).toBe(60000);

      // Upstream Retry-After: 120s waits the full 120s
      seedRepo(74, 'acme/retry-after-120');
      const observedWaits: number[] = [];
      let calls = 0;

      startBatchAnalysisJob(
        { repositoryIds: [74], configId: 'ai-1', concurrency: 1 },
        'default',
        {
          fetchReadme: async () => '',
          invokeAi: async () => {
            calls += 1;
            if (calls === 1) {
              throw new UpstreamRateLimitError('AI API rate limited (429)', 120000);
            }
            return JSON.stringify({ summary: 'Waited full 120s', tags: ['CLI'], platforms: ['cli'] });
          },
          waitMs: async (ms) => {
            observedWaits.push(ms);
            fakeNow += ms;
          },
        },
      );

      const realDeadline = realDateNow() + 3000;
      while (realDateNow() < realDeadline && getCurrentBatchAnalysisJob('default')?.status !== 'completed') {
        await new Promise((r) => setTimeout(r, 15));
      }
      expect(getCurrentBatchAnalysisJob('default')?.status).toBe('completed');
      expect(calls).toBe(2);
      expect(observedWaits).toEqual([120000]);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

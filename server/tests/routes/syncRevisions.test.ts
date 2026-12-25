import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-sync-revisions-'));
const defaultDbPath = path.join(tmpDir, 'data.db');

process.env.DB_PATH = defaultDbPath;
process.env.ENCRYPTION_KEY = 'a'.repeat(64);
process.env.API_SECRET = 'test-revisions-secret';

async function canOpenSqlite(): Promise<boolean> {
  try {
    const Database = (await import('better-sqlite3')).default;
    const db = new Database(':memory:');
    db.close();
    return true;
  } catch {
    return false;
  }
}

const dbAvailable = await canOpenSqlite();
const describeIfDb = dbAvailable ? describe : describe.skip;

const AUTH_HEADER = 'Bearer test-revisions-secret';

function makeRepo(id: number, owner: string, name: string) {
  return {
    id,
    name,
    full_name: `${owner}/${name}`,
    description: `${name} description`,
    html_url: `https://github.com/${owner}/${name}`,
    stargazers_count: id * 10,
    language: 'TypeScript',
    owner: { login: owner, avatar_url: `https://avatars.githubusercontent.com/u/${id}` },
    topics: ['test'],
    ai_tags: ['tag-a'],
    ai_platforms: ['web'],
    custom_tags: ['custom-a'],
  };
}

function makeRelease(id: number, repoId: number) {
  return {
    id,
    tag_name: `v${id}.0.0`,
    name: `Release ${id}`,
    body: `Release notes ${id}`,
    html_url: `https://github.com/alice/repo/releases/tag/v${id}.0.0`,
    published_at: '2026-01-01T00:00:00.000Z',
    is_read: false,
    assets: [{ id: id * 100, name: `app-${id}.zip`, size: 1024 }],
    repository: { id: repoId, full_name: 'alice/repo', name: 'repo' },
  };
}

describeIfDb('Per-slice sync_revisions, weak ETags, and 304 Not Modified', () => {
  let request: typeof import('supertest');
  let app: import('express').Express;
  let conn: typeof import('../../src/db/connection.js');

  beforeAll(async () => {
    conn = await import('../../src/db/connection.js');
    const migrations = await import('../../src/db/migrations.js');
    const index = await import('../../src/index.js');
    const supertest = await import('supertest');

    request = supertest.default;

    const db = conn.getDb();
    migrations.runMigrations(db);
    app = index.createApp();
  });

  afterAll(() => {
    try {
      conn.closeDb();
    } catch {
      /* ignore */
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('exposes ETag and allows If-None-Match in CORS headers', async () => {
    const res = await request(app)
      .options('/api/sync/revisions')
      .set('Origin', 'http://localhost:5173')
      .set('Access-Control-Request-Method', 'GET')
      .set('Access-Control-Request-Headers', 'Authorization, If-None-Match, X-GSM-Profile')
      .expect(204);

    expect(String(res.headers['access-control-allow-headers'] ?? '').toLowerCase()).toContain(
      'if-none-match',
    );

    const getRes = await request(app)
      .get('/api/sync/revisions')
      .set('Origin', 'http://localhost:5173')
      .set('Authorization', AUTH_HEADER)
      .expect(200);

    expect(String(getRes.headers['access-control-expose-headers'] ?? '').toLowerCase()).toContain(
      'etag',
    );
    expect(getRes.headers.etag).toMatch(/^W\/"revisions:/);
  });

  it('returns initial zero revisions and responds with 304 Not Modified on matching If-None-Match', async () => {
    const first = await request(app)
      .get('/api/sync/revisions')
      .set('Authorization', AUTH_HEADER)
      .expect(200);

    expect(first.body).toEqual({
      repos: 0,
      releases: 0,
      ai: 0,
      webdav: 0,
      embedding: 0,
      vectorSearch: 0,
      settings: 0,
    });
    expect(first.headers.etag).toBe('W/"revisions:0-0-0-0-0-0-0"');

    const notModified = await request(app)
      .get('/api/sync/revisions')
      .set('Authorization', AUTH_HEADER)
      .set('If-None-Match', first.headers.etag)
      .expect(304);

    expect(notModified.text).toBe('');
    expect(notModified.headers.etag).toBe(first.headers.etag);
  });

  it('increments only the matching slice revision for writes to each of the 7 tables', async () => {
    const getRevs = async () => {
      const res = await request(app)
        .get('/api/sync/revisions')
        .set('Authorization', AUTH_HEADER)
        .expect(200);
      return res.body as Record<string, number>;
    };

    const before0 = await getRevs();

    // 1. repositories
    await request(app)
      .put('/api/repositories')
      .set('Authorization', AUTH_HEADER)
      .send({ repositories: [makeRepo(1, 'alice', 'repo-1')], isFullSync: true })
      .expect(200);
    const afterRepos = await getRevs();
    expect(afterRepos.repos).toBeGreaterThan(before0.repos);
    expect({ ...afterRepos, repos: before0.repos }).toEqual(before0);

    // 2. releases
    await request(app)
      .put('/api/releases')
      .set('Authorization', AUTH_HEADER)
      .send({ releases: [makeRelease(10, 1)] })
      .expect(200);
    const afterReleases = await getRevs();
    expect(afterReleases.releases).toBeGreaterThan(afterRepos.releases);
    expect({ ...afterReleases, releases: afterRepos.releases }).toEqual(afterRepos);

    // 3. ai_configs
    await request(app)
      .put('/api/configs/ai/bulk')
      .set('Authorization', AUTH_HEADER)
      .send({
        configs: [
          {
            id: 'ai-1',
            name: 'OpenAI',
            apiType: 'openai',
            baseUrl: 'https://api.openai.com/v1',
            apiKey: 'sk-test-1234',
            model: 'gpt-4o',
            isActive: true,
          },
        ],
      })
      .expect(200);
    const afterAi = await getRevs();
    expect(afterAi.ai).toBeGreaterThan(afterReleases.ai);
    expect({ ...afterAi, ai: afterReleases.ai }).toEqual(afterReleases);

    // 4. webdav_configs
    await request(app)
      .put('/api/configs/webdav/bulk')
      .set('Authorization', AUTH_HEADER)
      .send({
        configs: [
          {
            id: 'wd-1',
            name: 'DAV',
            url: 'https://dav.example.com',
            username: 'u',
            password: 'secret-password',
            path: '/gsm',
            isActive: true,
          },
        ],
      })
      .expect(200);
    const afterWebdav = await getRevs();
    expect(afterWebdav.webdav).toBeGreaterThan(afterAi.webdav);
    expect({ ...afterWebdav, webdav: afterAi.webdav }).toEqual(afterAi);

    // 5. embedding_configs
    await request(app)
      .put('/api/configs/embedding/bulk')
      .set('Authorization', AUTH_HEADER)
      .send({
        configs: [
          {
            id: 'emb-1',
            name: 'Local',
            apiType: 'ollama',
            baseUrl: 'http://localhost:11434',
            apiKey: '',
            model: 'nomic',
            dimensions: 768,
            isActive: true,
          },
        ],
      })
      .expect(200);
    const afterEmbedding = await getRevs();
    expect(afterEmbedding.embedding).toBeGreaterThan(afterWebdav.embedding);
    expect({ ...afterEmbedding, embedding: afterWebdav.embedding }).toEqual(afterWebdav);

    // 6. vector_search_configs
    await request(app)
      .put('/api/configs/vector-search')
      .set('Authorization', AUTH_HEADER)
      .send({
        enabled: true,
        workerUrl: 'https://vec.example.com',
        authToken: 'tok',
        embeddingConfigId: 'emb-1',
      })
      .expect(200);
    const afterVector = await getRevs();
    expect(afterVector.vectorSearch).toBeGreaterThan(afterEmbedding.vectorSearch);
    expect({ ...afterVector, vectorSearch: afterEmbedding.vectorSearch }).toEqual(afterEmbedding);

    // 7. settings
    await request(app)
      .put('/api/settings')
      .set('Authorization', AUTH_HEADER)
      .send({ activeAIConfig: 'ai-1' })
      .expect(200);
    const afterSettings = await getRevs();
    expect(afterSettings.settings).toBeGreaterThan(afterVector.settings);
    expect({ ...afterSettings, settings: afterVector.settings }).toEqual(afterVector);
  });

  it('returns 304 Not Modified on all 7 slice GET endpoints (redacted configs) without parsing rows', async () => {
    const endpoints = [
      '/api/repositories?limit=10000',
      '/api/releases?limit=10000',
      '/api/configs/ai',
      '/api/configs/webdav',
      '/api/configs/embedding',
      '/api/configs/vector-search',
      '/api/settings',
    ];

    const etags = new Map<string, string>();
    for (const url of endpoints) {
      const res = await request(app).get(url).set('Authorization', AUTH_HEADER).expect(200);
      expect(res.headers.etag).toMatch(/^W\/"/);
      expect(res.headers['cache-control']).toBe('no-cache');
      etags.set(url, res.headers.etag);
    }

    // Spy on JSON.parse — 304 responses must short-circuit before scanning or parsing rows
    const parseSpy = vi.spyOn(JSON, 'parse');
    try {
      for (const url of endpoints) {
        const res = await request(app)
          .get(url)
          .set('Authorization', AUTH_HEADER)
          .set('If-None-Match', etags.get(url)!)
          .expect(304);
        expect(res.text).toBe('');
        expect(res.headers.etag).toBe(etags.get(url));
      }
      expect(parseSpy).not.toHaveBeenCalled();
    } finally {
      parseSpy.mockRestore();
    }
  });

  it('disables HTTP caching and ETag/304 on all four decrypted config endpoints while preserving Vary', async () => {
    const configEndpoints = [
      '/api/configs/ai',
      '/api/configs/webdav',
      '/api/configs/embedding',
      '/api/configs/vector-search',
    ];

    for (const basePath of configEndpoints) {
      const masked = await request(app).get(basePath).set('Authorization', AUTH_HEADER).expect(200);
      expect(masked.headers.etag).toMatch(/^W\/"/);

      const decrypted = await request(app)
        .get(`${basePath}?decrypt=true`)
        .set('Authorization', AUTH_HEADER)
        .expect(200);
      expect(decrypted.headers['cache-control']).toBe('no-store, no-cache, must-revalidate');
      expect(decrypted.headers.etag).toBeUndefined();
      expect(String(decrypted.headers.vary ?? '').toLowerCase()).toContain('x-gsm-profile');
      expect(String(decrypted.headers.vary ?? '').toLowerCase()).toContain('authorization');

      // Sending redacted ETag or wildcard If-None-Match to ?decrypt=true must still return 200, not 304
      for (const ifNoneMatch of [masked.headers.etag, '*']) {
        const conditional = await request(app)
          .get(`${basePath}?decrypt=true`)
          .set('Authorization', AUTH_HEADER)
          .set('If-None-Match', ifNoneMatch)
          .expect(200);
        expect(conditional.headers['cache-control']).toBe('no-store, no-cache, must-revalidate');
        expect(conditional.headers.etag).toBeUndefined();
        expect(String(conditional.headers.vary ?? '').toLowerCase()).toContain('x-gsm-profile');
        expect(String(conditional.headers.vary ?? '').toLowerCase()).toContain('authorization');
      }
    }
  });

  it('produces distinct ETags for query variants (e.g. page=1 vs page=2)', async () => {
    const page1 = await request(app)
      .get('/api/repositories?page=1&limit=10')
      .set('Authorization', AUTH_HEADER)
      .expect(200);
    const page2 = await request(app)
      .get('/api/repositories?page=2&limit=10')
      .set('Authorization', AUTH_HEADER)
      .expect(200);
    expect(page1.headers.etag).not.toBe(page2.headers.etag);
  });

  it('keeps ETags ASCII-safe for arbitrary query values and varies by profile/auth', async () => {
    const search = '中文 "quoted", comma';
    const first = await request(app)
      .get(`/api/repositories?limit=10&search=${encodeURIComponent(search)}`)
      .set('Authorization', AUTH_HEADER)
      .expect(200);
    expect(first.headers.etag).toMatch(/^W\/"repos:\d+:[A-Za-z0-9_-]+"$/);
    expect(String(first.headers.vary ?? '').toLowerCase()).toContain('x-gsm-profile');
    expect(String(first.headers.vary ?? '').toLowerCase()).toContain('authorization');

    const second = await request(app)
      .get(`/api/repositories?limit=10&search=${encodeURIComponent(search)}`)
      .set('Authorization', AUTH_HEADER)
      .set('If-None-Match', first.headers.etag)
      .expect(304);
    expect(second.headers.etag).toBe(first.headers.etag);

    const other = await request(app)
      .get('/api/repositories?limit=10&search=other')
      .set('Authorization', AUTH_HEADER)
      .expect(200);
    expect(other.headers.etag).not.toBe(first.headers.etag);

    const releases = await request(app)
      .get('/api/releases?limit=10&repo_id=1&unread=%22x%2Cy%22')
      .set('Authorization', AUTH_HEADER)
      .expect(200);
    expect(releases.headers.etag).toMatch(/^W\/"releases:\d+:[A-Za-z0-9_-]+"$/);

    const revisions = await request(app)
      .get('/api/sync/revisions')
      .set('Authorization', AUTH_HEADER)
      .expect(200);
    expect(String(revisions.headers.vary ?? '').toLowerCase()).toContain('x-gsm-profile');
  });

  it('invalidates ETag after a write and isolates revisions across profiles', async () => {
    const defaultBefore = await request(app)
      .get('/api/sync/revisions')
      .set('Authorization', AUTH_HEADER)
      .expect(200);

    const profileBefore = await request(app)
      .get('/api/sync/revisions')
      .set('Authorization', AUTH_HEADER)
      .set('X-GSM-Profile', 'p_rev_iso')
      .expect(200);

    // Fresh profile starts at 0 regardless of default profile's revisions
    expect(profileBefore.body).toEqual({
      repos: 0,
      releases: 0,
      ai: 0,
      webdav: 0,
      embedding: 0,
      vectorSearch: 0,
      settings: 0,
    });

    // Write to p_rev_iso settings only
    await request(app)
      .put('/api/settings')
      .set('Authorization', AUTH_HEADER)
      .set('X-GSM-Profile', 'p_rev_iso')
      .send({ theme: 'dark' })
      .expect(200);

    const profileAfter = await request(app)
      .get('/api/sync/revisions')
      .set('Authorization', AUTH_HEADER)
      .set('X-GSM-Profile', 'p_rev_iso')
      .expect(200);
    expect(profileAfter.body.settings).toBe(1);
    expect(profileAfter.body.repos).toBe(0);

    // Default profile revisions remain untouched and its old ETag still returns 304
    await request(app)
      .get('/api/sync/revisions')
      .set('Authorization', AUTH_HEADER)
      .set('If-None-Match', defaultBefore.headers.etag)
      .expect(304);

    // Profile revisions persist across DB close / re-open (simulating restart or LRU eviction)
    conn.closeDb();
    const profileReopened = await request(app)
      .get('/api/sync/revisions')
      .set('Authorization', AUTH_HEADER)
      .set('X-GSM-Profile', 'p_rev_iso')
      .expect(200);
    expect(profileReopened.body.settings).toBe(1);
  });

  it('registers zero trg_sync_rev_* triggers, bumps batch writes by strictly +1, preserves revision on rollback, and returns 404 for removed sync export/import routes', async () => {
    const db = conn.getDb();

    // 1. No per-row sync_revisions triggers exist and all 7 slices are seeded
    const triggers = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_sync_rev_%'",
      )
      .all();
    expect(triggers).toHaveLength(0);

    const sliceRows = db.prepare('SELECT slice FROM sync_revisions ORDER BY slice').all() as Array<{
      slice: string;
    }>;
    expect(sliceRows.map((r) => r.slice)).toEqual([
      'ai',
      'embedding',
      'releases',
      'repos',
      'settings',
      'vectorSearch',
      'webdav',
    ]);

    const getRevs = async () =>
      (await request(app).get('/api/sync/revisions').set('Authorization', AUTH_HEADER).expect(200))
        .body as Record<string, number>;

    // 2. Batch writes of multiple rows increment each affected slice by strictly +1
    const beforeBatch = await getRevs();
    const tenRepos = Array.from({ length: 10 }, (_, idx) =>
      makeRepo(100 + idx, 'batch-owner', `batch-repo-${idx}`),
    );
    await request(app)
      .put('/api/repositories')
      .set('Authorization', AUTH_HEADER)
      .send({ repositories: tenRepos, isFullSync: false })
      .expect(200);
    expect((await getRevs()).repos).toBe(beforeBatch.repos + 1);

    const tenReleases = Array.from({ length: 10 }, (_, idx) => makeRelease(1000 + idx, 100));
    await request(app)
      .put('/api/releases')
      .set('Authorization', AUTH_HEADER)
      .send({ releases: tenReleases })
      .expect(200);
    expect((await getRevs()).releases).toBe(beforeBatch.releases + 1);

    await request(app)
      .put('/api/settings')
      .set('Authorization', AUTH_HEADER)
      .send({ k1: 'v1', k2: 'v2', k3: 'v3' })
      .expect(200);
    expect((await getRevs()).settings).toBe(beforeBatch.settings + 1);

    // 3. Rolled-back transaction (422 partial skip) must NOT increment revision
    const beforeRollback = await getRevs();
    await request(app)
      .put('/api/configs/ai/bulk')
      .set('Authorization', AUTH_HEADER)
      .send({
        configs: [
          {
            id: 'ai-rollback',
            name: 'Missing Secret',
            apiType: 'openai',
            baseUrl: 'https://api.example.com/v1',
            apiKey: '',
            model: 'gpt-4o',
            isActive: false,
          },
        ],
      })
      .expect(422);
    expect((await getRevs()).ai).toBe(beforeRollback.ai);

    // 4. Removed unused sync export/import routes return 404
    await request(app).post('/api/sync/export').set('Authorization', AUTH_HEADER).expect(404);
    await request(app)
      .post('/api/sync/import')
      .set('Authorization', AUTH_HEADER)
      .send({})
      .expect(404);
  });
});

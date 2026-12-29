import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type DatabaseType from 'better-sqlite3';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-proxy-cache-'));
const defaultDbPath = path.join(tmpDir, 'data.db');

process.env.DB_PATH = defaultDbPath;
process.env.ENCRYPTION_KEY = 'a'.repeat(64);
process.env.API_SECRET = 'test-proxy-cache-secret';

const proxyRequestMock = vi.fn();

vi.mock('../../src/services/proxyService.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/services/proxyService.js')>();
  return {
    ...actual,
    validateUrl: vi.fn(),
    proxyRequest: proxyRequestMock,
  };
});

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

const AUTH_HEADER = 'Bearer test-proxy-cache-secret';

describeIfDb('Proxy config cache (unit + HTTP integration)', () => {
  let request: typeof import('supertest');
  let app: import('express').Express;
  let conn: typeof import('../../src/db/connection.js');
  let cryptoSvc: typeof import('../../src/services/crypto.js');
  let cacheSvc: typeof import('../../src/services/proxyConfigCache.js');
  let BetterSqlite3: typeof DatabaseType;

  beforeAll(async () => {
    BetterSqlite3 = (await import('better-sqlite3')).default;
    conn = await import('../../src/db/connection.js');
    cryptoSvc = await import('../../src/services/crypto.js');
    cacheSvc = await import('../../src/services/proxyConfigCache.js');
    const migrations = await import('../../src/db/migrations.js');
    const index = await import('../../src/index.js');
    const supertest = await import('supertest');

    request = supertest.default;
    const db = conn.getDb();
    migrations.runMigrations(db);
    app = index.createApp();
  });

  beforeEach(() => {
    proxyRequestMock.mockReset();
    proxyRequestMock.mockImplementation(async (opts: { preserveRawResponse?: boolean }) => ({
      status: 200,
      data: opts?.preserveRawResponse ? '{"ok":true}' : { ok: true },
      headers: { 'content-type': 'application/json' },
    }));
  });

  afterAll(() => {
    try {
      conn.closeDb();
    } catch {
      /* ignore */
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('caches GitHub token, proxy config, AI config, and WebDAV config across repeated requests and invalidates on updates', async () => {
    // 1. Seed initial configs via real HTTP routes
    await request(app)
      .put('/api/settings')
      .set('Authorization', AUTH_HEADER)
      .send({ github_token: 'ghp_initial_token_1' })
      .expect(200);

    await request(app)
      .put('/api/settings/proxy')
      .set('Authorization', AUTH_HEADER)
      .send({
        enabled: true,
        type: 'http',
        host: '127.0.0.1',
        port: 7890,
        username: 'u1',
        password: 'p1',
      })
      .expect(200);

    await request(app)
      .put('/api/configs/ai/bulk')
      .set('Authorization', AUTH_HEADER)
      .send({
        configs: [
          {
            id: 'ai-1',
            name: 'Primary AI',
            apiType: 'openai',
            baseUrl: 'https://api.openai.com/v1',
            apiKey: 'sk-initial-key',
            model: 'gpt-4o-mini',
            isActive: true,
          },
        ],
      })
      .expect(200);

    await request(app)
      .put('/api/configs/webdav/bulk')
      .set('Authorization', AUTH_HEADER)
      .send({
        configs: [
          {
            id: 'wd-1',
            name: 'Primary WebDAV',
            url: 'https://dav.example.com',
            username: 'alice',
            password: 'wd-initial-password',
            isActive: true,
          },
        ],
      })
      .expect(200);

    const db = conn.getDb();
    cacheSvc.clearProxyConfigCache(db);

    const prepareSpy = vi.spyOn(db, 'prepare');

    // 2. Repeated GitHub proxy requests: cold load queries settings once, subsequent hits avoid SQLite
    await request(app)
      .post('/api/proxy/github/user')
      .set('Authorization', AUTH_HEADER)
      .send({ method: 'GET' })
      .expect(200);
    const settingsQueriesAfterFirst = prepareSpy.mock.calls.filter(([sql]) =>
      String(sql).includes('FROM settings'),
    ).length;
    expect(settingsQueriesAfterFirst).toBe(2); // github_token + proxy_config

    await request(app)
      .post('/api/proxy/github/search/repositories')
      .set('Authorization', AUTH_HEADER)
      .send({ query_params: { q: 'vitest' } })
      .expect(200);
    await request(app)
      .post('/api/proxy/github-raw')
      .set('Authorization', AUTH_HEADER)
      .send({ url: 'https://raw.githubusercontent.com/octocat/Hello-World/main/README' })
      .expect(200);

    const settingsQueriesAfterHits = prepareSpy.mock.calls.filter(([sql]) =>
      String(sql).includes('FROM settings'),
    ).length;
    expect(settingsQueriesAfterHits).toBe(2); // 0 additional settings queries

    expect(proxyRequestMock.mock.calls[0][0].headers.Authorization).toBe(
      'Bearer ghp_initial_token_1',
    );
    expect(proxyRequestMock.mock.calls[0][0].proxyConfig).toMatchObject({
      host: '127.0.0.1',
      port: 7890,
      password: 'p1',
    });

    // 3. Repeated AI proxy requests: cold load queries ai_configs once, second request hits cache
    await request(app)
      .post('/api/proxy/ai')
      .set('Authorization', AUTH_HEADER)
      .send({ configId: 'ai-1', body: { messages: [] } })
      .expect(200);
    await request(app)
      .post('/api/proxy/ai')
      .set('Authorization', AUTH_HEADER)
      .send({ configId: 'ai-1', body: { messages: [] } })
      .expect(200);

    const aiQueries = prepareSpy.mock.calls.filter(([sql]) =>
      String(sql).includes('FROM ai_configs'),
    ).length;
    expect(aiQueries).toBe(1);
    expect(proxyRequestMock.mock.calls[3][0].headers.Authorization).toBe('Bearer sk-initial-key');
    expect(proxyRequestMock.mock.calls[4][0].headers.Authorization).toBe('Bearer sk-initial-key');

    // 4. Repeated WebDAV proxy requests: cold load queries webdav_configs once, second request hits cache
    await request(app)
      .post('/api/proxy/webdav')
      .set('Authorization', AUTH_HEADER)
      .send({ configId: 'wd-1', method: 'GET', path: '/backup.json' })
      .expect(200);
    await request(app)
      .post('/api/proxy/webdav')
      .set('Authorization', AUTH_HEADER)
      .send({ configId: 'wd-1', method: 'GET', path: '/backup.json' })
      .expect(200);

    const webdavQueries = prepareSpy.mock.calls.filter(([sql]) =>
      String(sql).includes('FROM webdav_configs'),
    ).length;
    expect(webdavQueries).toBe(1);
    expect(proxyRequestMock.mock.calls[5][0].headers.Authorization).toBe(
      `Basic ${Buffer.from('alice:wd-initial-password').toString('base64')}`,
    );

    prepareSpy.mockRestore();

    // 5. Update every config via API and verify immediate cache invalidation
    await request(app)
      .put('/api/settings')
      .set('Authorization', AUTH_HEADER)
      .send({ github_token: 'ghp_updated_token_2' })
      .expect(200);

    await request(app)
      .put('/api/settings/proxy')
      .set('Authorization', AUTH_HEADER)
      .send({
        enabled: true,
        type: 'http',
        host: '127.0.0.1',
        port: 7891,
        username: 'u2',
        password: 'p2',
      })
      .expect(200);

    await request(app)
      .put('/api/configs/ai/bulk')
      .set('Authorization', AUTH_HEADER)
      .send({
        configs: [
          {
            id: 'ai-1',
            name: 'Primary AI',
            apiType: 'openai',
            baseUrl: 'https://api.openai.com/v1',
            apiKey: 'sk-updated-key-2',
            model: 'gpt-4o',
            isActive: true,
          },
        ],
      })
      .expect(200);

    await request(app)
      .put('/api/configs/webdav/bulk')
      .set('Authorization', AUTH_HEADER)
      .send({
        configs: [
          {
            id: 'wd-1',
            name: 'Primary WebDAV',
            url: 'https://dav.example.com',
            username: 'alice',
            password: 'wd-updated-password-2',
            isActive: true,
          },
        ],
      })
      .expect(200);

    proxyRequestMock.mockClear();

    await request(app)
      .post('/api/proxy/github/user')
      .set('Authorization', AUTH_HEADER)
      .send({ method: 'GET' })
      .expect(200);
    expect(proxyRequestMock.mock.calls[0][0].headers.Authorization).toBe(
      'Bearer ghp_updated_token_2',
    );
    expect(proxyRequestMock.mock.calls[0][0].proxyConfig).toMatchObject({
      port: 7891,
      password: 'p2',
    });

    await request(app)
      .post('/api/proxy/ai')
      .set('Authorization', AUTH_HEADER)
      .send({ configId: 'ai-1', body: { messages: [] } })
      .expect(200);
    expect(proxyRequestMock.mock.calls[1][0].headers.Authorization).toBe('Bearer sk-updated-key-2');

    await request(app)
      .post('/api/proxy/webdav')
      .set('Authorization', AUTH_HEADER)
      .send({ configId: 'wd-1', method: 'GET', path: '/backup.json' })
      .expect(200);
    expect(proxyRequestMock.mock.calls[2][0].headers.Authorization).toBe(
      `Basic ${Buffer.from('alice:wd-updated-password-2').toString('base64')}`,
    );
  });

  it('isolates caches across profiles and cleans up on profile deletion', async () => {
    await request(app)
      .put('/api/settings')
      .set('Authorization', AUTH_HEADER)
      .set('X-GSM-Profile', 'p_cache_a')
      .send({ github_token: 'ghp_profile_a_token' })
      .expect(200);

    await request(app)
      .put('/api/settings')
      .set('Authorization', AUTH_HEADER)
      .set('X-GSM-Profile', 'p_cache_b')
      .send({ github_token: 'ghp_profile_b_token' })
      .expect(200);

    const [resA, resB] = await Promise.all([
      request(app)
        .post('/api/proxy/github/user')
        .set('Authorization', AUTH_HEADER)
        .set('X-GSM-Profile', 'p_cache_a')
        .send({ method: 'GET' }),
      request(app)
        .post('/api/proxy/github/user')
        .set('Authorization', AUTH_HEADER)
        .set('X-GSM-Profile', 'p_cache_b')
        .send({ method: 'GET' }),
    ]);

    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);

    const authHeaders = proxyRequestMock.mock.calls.map(
      (call) => (call[0] as { headers: { Authorization: string } }).headers.Authorization,
    );
    expect(authHeaders.sort()).toEqual([
      'Bearer ghp_profile_a_token',
      'Bearer ghp_profile_b_token',
    ]);

    // Delete p_cache_b and recreate with a fresh token -> must not leak old cached credential
    await request(app)
      .delete('/api/profiles/p_cache_b')
      .set('Authorization', AUTH_HEADER)
      .expect(200);

    await request(app)
      .post('/api/proxy/github/user')
      .set('Authorization', AUTH_HEADER)
      .set('X-GSM-Profile', 'p_cache_b')
      .send({ method: 'GET' })
      .expect(400, {
        error: 'GitHub token not configured',
        code: 'GITHUB_TOKEN_NOT_CONFIGURED',
      });
  });

  it('does not cache missing or corrupt credentials and recovers immediately once fixed', async () => {
    // Profile with no token configured
    await request(app)
      .post('/api/proxy/github/user')
      .set('Authorization', AUTH_HEADER)
      .set('X-GSM-Profile', 'p_corrupt_test')
      .send({ method: 'GET' })
      .expect(400, {
        error: 'GitHub token not configured',
        code: 'GITHUB_TOKEN_NOT_CONFIGURED',
      });

    // Write corrupted ciphertext directly into DB
    const profileDb = conn.acquireProfileDb('p_corrupt_test');
    try {
      profileDb
        .prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
        .run('github_token', 'corrupted:ciphertext:value');
    } finally {
      conn.releaseProfileDb('p_corrupt_test');
    }

    await request(app)
      .post('/api/proxy/github/user')
      .set('Authorization', AUTH_HEADER)
      .set('X-GSM-Profile', 'p_corrupt_test')
      .send({ method: 'GET' })
      .expect(500, {
        error: 'Failed to decrypt GitHub token',
        code: 'GITHUB_TOKEN_DECRYPT_FAILED',
      });

    // Repair directly in DB without bumping sync_revisions -> must recover immediately because failure was not cached
    const repairedDb = conn.acquireProfileDb('p_corrupt_test');
    try {
      const validEncrypted = cryptoSvc.encrypt('ghp_repaired_token', 'a'.repeat(64));
      repairedDb
        .prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
        .run('github_token', validEncrypted);
    } finally {
      conn.releaseProfileDb('p_corrupt_test');
    }

    await request(app)
      .post('/api/proxy/github/user')
      .set('Authorization', AUTH_HEADER)
      .set('X-GSM-Profile', 'p_corrupt_test')
      .send({ method: 'GET' })
      .expect(200);

    expect(proxyRequestMock.mock.calls[0][0].headers.Authorization).toBe(
      'Bearer ghp_repaired_token',
    );
  });

  it('returns shallow copies so caller mutations cannot pollute shared cache and honors TTL fallback', () => {
    const memDb = new BetterSqlite3(':memory:');
    try {
      const key = 'b'.repeat(64);
      memDb.exec(`
        CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE sync_revisions (slice TEXT PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 0);
        INSERT INTO sync_revisions (slice, revision) VALUES ('settings', 0);
      `);
      memDb.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(
        'proxy_config',
        JSON.stringify({
          enabled: true,
          type: 'http',
          host: '127.0.0.1',
          port: 7890,
          password_encrypted: cryptoSvc.encrypt('secret-pw', key),
        }),
      );

      const first = cacheSvc.getCachedProxyConfig(memDb, key, 50);
      expect(first).toMatchObject({ host: '127.0.0.1', port: 7890, password: 'secret-pw' });

      // Mutate returned snapshot
      if (first) {
        first.host = 'mutated.invalid';
        first.password = 'mutated-pw';
      }

      // Subsequent hit must still return pristine cached values
      const second = cacheSvc.getCachedProxyConfig(memDb, key, 50);
      expect(second).toMatchObject({ host: '127.0.0.1', port: 7890, password: 'secret-pw' });

      // Out-of-process DB edit (no bumpSyncRevisions) is picked up once TTL expires
      vi.useFakeTimers();
      try {
        vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
        cacheSvc.clearProxyConfigCache(memDb);
        expect(cacheSvc.getCachedProxyConfig(memDb, key, 100)?.port).toBe(7890);

        memDb
          .prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
          .run(
            'proxy_config',
            JSON.stringify({ enabled: true, type: 'http', host: '127.0.0.1', port: 9999 }),
          );

        // Before TTL expires -> still cached
        vi.advanceTimersByTime(50);
        expect(cacheSvc.getCachedProxyConfig(memDb, key, 100)?.port).toBe(7890);

        // After TTL expires -> re-reads from DB
        vi.advanceTimersByTime(60);
        expect(cacheSvc.getCachedProxyConfig(memDb, key, 100)?.port).toBe(9999);
      } finally {
        vi.useRealTimers();
      }
    } finally {
      memDb.close();
    }
  });

  it('degrades gracefully to direct DB queries on minimal mock DBs without sync_revisions', () => {
    const key = 'c'.repeat(64);
    let currentToken = cryptoSvc.encrypt('tok-1', key);
    const minimalDb = {
      prepare: (sql: string) => ({
        get: (arg: string) => {
          if (sql.includes('FROM settings') && arg === 'github_token') {
            return { value: currentToken };
          }
          return undefined;
        },
      }),
    } as unknown as DatabaseType.Database;

    expect(cacheSvc.getCachedGitHubToken(minimalDb, key)).toEqual({
      status: 'ok',
      token: 'tok-1',
    });

    currentToken = cryptoSvc.encrypt('tok-2', key);
    expect(cacheSvc.getCachedGitHubToken(minimalDb, key)).toEqual({
      status: 'ok',
      token: 'tok-2',
    });
  });

  it('fails closed on corrupt proxy passwords and never caches the failure', () => {
    const memDb = new BetterSqlite3(':memory:');
    try {
      const key = 'f'.repeat(64);
      memDb.exec(`
        CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE sync_revisions (slice TEXT PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 0);
        INSERT INTO sync_revisions (slice, revision) VALUES ('settings', 0);
      `);
      const upsert = memDb.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
      const base = { enabled: true, type: 'http', host: '127.0.0.1', port: 7890 };

      upsert.run('proxy_config', JSON.stringify({ ...base, password_encrypted: 'corrupt' }));
      expect(cacheSvc.getCachedProxyConfig(memDb, key)).toBeNull();

      upsert.run('proxy_config', JSON.stringify({ ...base, password_encrypted: 123 }));
      expect(cacheSvc.getCachedProxyConfig(memDb, key)).toBeNull();

      // Repair directly in DB without bumping sync_revisions -> recovers immediately
      upsert.run(
        'proxy_config',
        JSON.stringify({ ...base, password_encrypted: cryptoSvc.encrypt('pw', key) }),
      );
      expect(cacheSvc.getCachedProxyConfig(memDb, key)).toMatchObject({
        host: '127.0.0.1',
        port: 7890,
        password: 'pw',
      });
    } finally {
      memDb.close();
    }
  });
});

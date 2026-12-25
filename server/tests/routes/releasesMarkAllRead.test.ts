import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-mark-all-read-'));
const defaultDbPath = path.join(tmpDir, 'data.db');

process.env.DB_PATH = defaultDbPath;
process.env.ENCRYPTION_KEY = 'a'.repeat(64);
process.env.API_SECRET = 'test-mark-all-read-secret';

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

const AUTH_HEADER = 'Bearer test-mark-all-read-secret';

describeIfDb('POST /api/releases/mark-all-read unread-only filtering', () => {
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

  it('updates only is_read = 0 and is_read IS NULL rows, returns exact count, and preserves sync_revisions & 304 ETag on zero-unread calls', async () => {
    const db = conn.getDb();

    // Seed read (is_read = 1), unread (is_read = 0), and legacy nullable (is_read IS NULL) rows
    const insertRelease = db.prepare(`
      INSERT INTO releases (
        id, tag_name, name, body, published_at, html_url, assets,
        repo_id, repo_full_name, repo_name, prerelease, draft, is_read
      ) VALUES (?, ?, ?, ?, ?, ?, '[]', ?, 'alice/repo', 'repo', 0, 0, ?)
    `);

    insertRelease.run(
      1,
      'v1.0.0',
      'Release 1',
      'notes',
      '2026-01-01T00:00:00.000Z',
      'https://github.com/alice/repo/releases/tag/v1.0.0',
      1,
      1,
    );
    insertRelease.run(
      2,
      'v1.1.0',
      'Release 2',
      'notes',
      '2026-01-02T00:00:00.000Z',
      'https://github.com/alice/repo/releases/tag/v1.1.0',
      1,
      1,
    );
    insertRelease.run(
      3,
      'v1.2.0',
      'Release 3',
      'notes',
      '2026-01-03T00:00:00.000Z',
      'https://github.com/alice/repo/releases/tag/v1.2.0',
      1,
      0,
    );
    insertRelease.run(
      4,
      'v1.3.0',
      'Release 4',
      'notes',
      '2026-01-04T00:00:00.000Z',
      'https://github.com/alice/repo/releases/tag/v1.3.0',
      1,
      0,
    );
    insertRelease.run(
      5,
      'v1.4.0',
      'Release 5',
      'notes',
      '2026-01-05T00:00:00.000Z',
      'https://github.com/alice/repo/releases/tag/v1.4.0',
      1,
      null,
    );

    const revBeforeFirst = (
      await request(app).get('/api/sync/revisions').set('Authorization', AUTH_HEADER).expect(200)
    ).body.releases as number;

    // First call: must update exactly the 2 zero rows + 1 NULL row = 3 rows
    const firstMark = await request(app)
      .post('/api/releases/mark-all-read')
      .set('Authorization', AUTH_HEADER)
      .expect(200);
    expect(firstMark.body).toEqual({ updated: 3 });

    const remainingUnread = db
      .prepare('SELECT COUNT(*) as c FROM releases WHERE is_read = 0 OR is_read IS NULL')
      .get() as { c: number };
    expect(remainingUnread.c).toBe(0);

    const revAfterFirst = (
      await request(app).get('/api/sync/revisions').set('Authorization', AUTH_HEADER).expect(200)
    ).body.releases as number;
    // Transaction-level revision bump: 3 rows updated in one transaction increments revision by 1
    expect(revAfterFirst).toBe(revBeforeFirst + 1);

    // Fetch /api/releases to capture its ETag
    const releasesResp = await request(app)
      .get('/api/releases?limit=100')
      .set('Authorization', AUTH_HEADER)
      .expect(200);
    const etag = releasesResp.headers.etag;
    expect(etag).toMatch(/^W\/"releases:/);

    // Second call with 0 unread rows: must report updated: 0 and NOT bump sync_revisions.releases
    const secondMark = await request(app)
      .post('/api/releases/mark-all-read')
      .set('Authorization', AUTH_HEADER)
      .expect(200);
    expect(secondMark.body).toEqual({ updated: 0 });

    const revAfterSecond = (
      await request(app).get('/api/sync/revisions').set('Authorization', AUTH_HEADER).expect(200)
    ).body.releases as number;
    expect(revAfterSecond).toBe(revAfterFirst);

    // Conditional GET /api/releases with previous ETag must still return 304 Not Modified
    const notModified = await request(app)
      .get('/api/releases?limit=100')
      .set('Authorization', AUTH_HEADER)
      .set('If-None-Match', etag)
      .expect(304);
    expect(notModified.text).toBe('');
    expect(notModified.headers.etag).toBe(etag);
  });
});

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// Isolate DB before importing app modules that call getDb()
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-repos-'));
const defaultDbPath = path.join(tmpDir, 'data.db');

process.env.DB_PATH = defaultDbPath;
process.env.ENCRYPTION_KEY = 'f'.repeat(64);
process.env.API_SECRET = 'test-repos-secret';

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

const AUTH_HEADER = 'Bearer test-repos-secret';

function makeRepo(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: `repo-${id}`,
    full_name: `owner/repo-${id}`,
    description: `description-${id}`,
    html_url: `https://github.com/owner/repo-${id}`,
    stargazers_count: id * 10,
    language: 'TypeScript',
    owner: { login: 'owner', avatar_url: `https://avatars.githubusercontent.com/u/${id}` },
    topics: ['test'],
    ...overrides,
  };
}

describeIfDb('PUT /api/repositories conflict & analysis reset semantics', () => {
  let request: typeof import('supertest').default;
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

  beforeEach(() => {
    const db = conn.getDb();
    db.prepare('DELETE FROM releases').run();
    db.prepare('DELETE FROM repositories').run();
  });

  afterAll(() => {
    try {
      conn.closeDb();
    } catch {
      /* ignore */
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const putRepos = (repositories: Record<string, unknown>[], isFullSync = true) =>
    request(app)
      .put('/api/repositories')
      .set('Authorization', AUTH_HEADER)
      .send({ repositories, isFullSync });

  const getRepos = async () => {
    const res = await request(app)
      .get('/api/repositories')
      .set('Authorization', AUTH_HEADER)
      .expect(200);
    return res.body.repositories as Array<Record<string, unknown>>;
  };

  describe('unversioned category change protection (Inline Thread #5)', () => {
    it('rejects an unversioned client changing custom_category against a versioned DB row with 409', async () => {
      await putRepos([
        makeRepo(1, {
          custom_category: 'Manual',
          category_locked: true,
          category_edited_at: '2026-12-02T11:01:00.000Z',
        }),
        makeRepo(2),
      ]).expect(200);

      // Legacy client omits category_edited_at and sends a different category in a full sync
      const res = await putRepos([
        makeRepo(1, {
          custom_category: 'Legacy Edit',
          category_locked: true,
          stargazers_count: 999,
        }),
      ], true).expect(409);

      expect(res.body.code).toBe('CATEGORY_EDIT_CONFLICT');
      expect(res.body.conflicts).toEqual([
        {
          id: 1,
          full_name: 'owner/repo-1',
          server_custom_category: 'Manual',
          server_category_locked: true,
          server_category_edited_at: '2026-12-02T11:01:00.000Z',
        },
      ]);

      // Transaction must roll back completely: neither repo 1 nor repo 2 (isFullSync delete) is mutated
      const rows = await getRepos();
      expect(rows).toHaveLength(2);
      const repo1 = rows.find((r) => r.id === 1);
      expect(repo1).toMatchObject({
        custom_category: 'Manual',
        category_locked: true,
        category_edited_at: '2026-12-02T11:01:00.000Z',
        stargazers_count: 10,
      });
    });

    it('rejects an unversioned client clearing or unlocking a versioned DB category with 409', async () => {
      await putRepos([
        makeRepo(1, {
          custom_category: 'Manual',
          category_locked: true,
          category_edited_at: '2026-12-02T11:01:00.000Z',
        }),
      ]).expect(200);

      // Unversioned clear
      const clearConflictRes = await putRepos([
        makeRepo(1, { custom_category: '', category_locked: false }),
      ]).expect(409);
      expect(clearConflictRes.body.conflicts).toEqual([
        {
          id: 1,
          full_name: 'owner/repo-1',
          server_custom_category: 'Manual',
          server_category_locked: true,
          server_category_edited_at: '2026-12-02T11:01:00.000Z',
        },
      ]);

      // Unversioned unlock while keeping category name
      await putRepos([
        makeRepo(1, { custom_category: 'Manual', category_locked: false, category_edited_at: null }),
      ]).expect(409);

      const [repo1] = await getRepos();
      expect(repo1).toMatchObject({
        custom_category: 'Manual',
        category_locked: true,
        category_edited_at: '2026-12-02T11:01:00.000Z',
      });
    });

    it('allows an unversioned client to sync other fields when category and lock match the versioned DB row', async () => {
      await putRepos([
        makeRepo(1, {
          custom_category: 'Manual',
          category_locked: true,
          category_edited_at: '2026-12-02T11:01:00.000Z',
        }),
      ]).expect(200);

      await putRepos([
        makeRepo(1, {
          custom_category: 'Manual',
          category_locked: true,
          stargazers_count: 777,
        }),
      ]).expect(200);

      const [repo1] = await getRepos();
      expect(repo1).toMatchObject({
        custom_category: 'Manual',
        category_locked: true,
        category_edited_at: '2026-12-02T11:01:00.000Z',
        stargazers_count: 777,
      });
    });

    it('preserves versioned multi-device LWW (older versioned snapshot returns 200 and keeps newer server edit)', async () => {
      await putRepos([
        makeRepo(1, {
          custom_category: 'Newer',
          category_locked: true,
          category_edited_at: '2026-12-02T11:02:00.000Z',
        }),
      ]).expect(200);

      await putRepos([
        makeRepo(1, {
          custom_category: 'Older',
          category_locked: false,
          category_edited_at: '2026-12-02T11:01:00.000Z',
        }),
      ]).expect(200);

      const [repo1] = await getRepos();
      expect(repo1).toMatchObject({
        custom_category: 'Newer',
        category_locked: true,
        category_edited_at: '2026-12-02T11:02:00.000Z',
      });
    });

    it('allows a newer category_edited_at to update category even when analyzed_at is stale', async () => {
      await putRepos([
        makeRepo(1, {
          ai_summary: 'Fresh AI',
          analyzed_at: '2026-12-02T11:00:00.000Z',
          custom_category: 'Auto',
          category_locked: false,
          category_edited_at: '2026-12-02T11:00:00.000Z',
        }),
      ]).expect(200);

      await putRepos([
        makeRepo(1, {
          ai_summary: 'Stale AI',
          analyzed_at: '2026-12-02T10:00:00.000Z',
          custom_category: 'Manual Override',
          category_locked: true,
          category_edited_at: '2026-12-02T11:05:00.000Z',
        }),
      ]).expect(200);

      const [repo1] = await getRepos();
      expect(repo1).toMatchObject({
        ai_summary: 'Fresh AI',
        analyzed_at: '2026-12-02T11:00:00.000Z',
        custom_category: 'Manual Override',
        category_locked: true,
        category_edited_at: '2026-12-02T11:05:00.000Z',
      });
    });

    it('rejects malformed category_edited_at with 400', async () => {
      const res = await putRepos([
        makeRepo(1, { category_edited_at: 'not-a-timestamp' }),
      ]).expect(400);

      expect(res.body.code).toBe('INVALID_CATEGORY_EDITED_AT');
    });
  });

  describe('explicit analysis reset signal (Review 8 Minor #20)', () => {
    it('keeps stale-snapshot protection when analyzed_at is omitted without analysis_reset_at', async () => {
      await putRepos([
        makeRepo(1, {
          ai_summary: 'Failed run summary',
          ai_tags: ['old-tag'],
          ai_platforms: ['web'],
          analyzed_at: '2026-12-02T10:00:00.000Z',
          analysis_failed: true,
        }),
      ]).expect(200);

      // Ordinary payload missing analyzed_at and analysis_reset_at
      await putRepos([
        makeRepo(1, {
          analysis_failed: false,
        }),
      ]).expect(200);

      const [repo1] = await getRepos();
      expect(repo1).toMatchObject({
        ai_summary: 'Failed run summary',
        ai_tags: ['old-tag'],
        ai_platforms: ['web'],
        analyzed_at: '2026-12-02T10:00:00.000Z',
        analysis_failed: true,
      });
    });

    it('clears analysis_failed and AI fields when analysis_reset_at is >= DB analyzed_at', async () => {
      await putRepos([
        makeRepo(1, {
          ai_summary: 'Failed run summary',
          ai_tags: ['old-tag'],
          ai_platforms: ['web'],
          analyzed_at: '2026-12-02T10:00:00.000Z',
          analysis_failed: true,
        }),
      ]).expect(200);

      await putRepos([
        makeRepo(1, {
          analysis_failed: false,
          analysis_reset_at: '2026-12-02T10:05:00.000Z',
        }),
      ]).expect(200);

      const [repo1] = await getRepos();
      expect(repo1.analyzed_at).toBeNull();
      expect(repo1.analysis_failed).toBe(false);
      expect(repo1.ai_summary).toBeNull();
      expect(repo1.ai_tags).toEqual([]);
      expect(repo1.ai_platforms).toEqual([]);
    });

    it('clears analysis_failed even when DB analyzed_at is null', async () => {
      await putRepos([
        makeRepo(1, {
          analysis_failed: true,
        }),
      ]).expect(200);

      await putRepos([
        makeRepo(1, {
          analysis_failed: false,
          analysis_reset_at: '2026-12-02T10:05:00.000Z',
        }),
      ]).expect(200);

      const [repo1] = await getRepos();
      expect(repo1.analyzed_at).toBeNull();
      expect(repo1.analysis_failed).toBe(false);
    });

    it('preserves remaining AI fields on partial restore when analysis_reset_at clears analyzed_at', async () => {
      await putRepos([
        makeRepo(1, {
          ai_summary: 'Old summary',
          ai_tags: ['kept-tag'],
          ai_platforms: ['linux'],
          analyzed_at: '2026-12-02T10:00:00.000Z',
          analysis_failed: true,
        }),
      ]).expect(200);

      // Partial restore: description restored to original, tags kept
      await putRepos([
        makeRepo(1, {
          ai_tags: ['kept-tag'],
          ai_platforms: ['linux'],
          analysis_reset_at: '2026-12-02T10:05:00.000Z',
        }),
      ]).expect(200);

      const [repo1] = await getRepos();
      expect(repo1.ai_summary).toBeNull();
      expect(repo1.analyzed_at).toBeNull();
      expect(repo1.analysis_failed).toBe(false);
      expect(repo1.ai_tags).toEqual(['kept-tag']);
      expect(repo1.ai_platforms).toEqual(['linux']);
    });

    it('protects newer background analysis completed after analysis_reset_at', async () => {
      await putRepos([
        makeRepo(1, {
          ai_summary: 'Fresh background summary',
          ai_tags: ['fresh'],
          ai_platforms: ['web'],
          analyzed_at: '2026-12-02T10:10:00.000Z',
          analysis_failed: false,
        }),
      ]).expect(200);

      // Stale client snapshot carrying an older reset timestamp
      await putRepos([
        makeRepo(1, {
          analysis_failed: false,
          analysis_reset_at: '2026-12-02T10:05:00.000Z',
        }),
      ]).expect(200);

      const [repo1] = await getRepos();
      expect(repo1).toMatchObject({
        ai_summary: 'Fresh background summary',
        ai_tags: ['fresh'],
        ai_platforms: ['web'],
        analyzed_at: '2026-12-02T10:10:00.000Z',
        analysis_failed: false,
      });
    });

    it('rejects malformed analysis_reset_at with 400', async () => {
      const res = await putRepos([
        makeRepo(1, { analysis_reset_at: 'invalid-date' }),
      ]).expect(400);

      expect(res.body.code).toBe('INVALID_ANALYSIS_RESET_AT');
    });

    it('persists analysis_reset_at, blocks stale snapshots from resurrecting cleared analysis, and allows strictly newer analysis', async () => {
      // Device A had an analysis at 10:00 and resets it at 10:05
      await putRepos([
        makeRepo(1, {
          ai_summary: 'Old summary',
          ai_tags: ['old-tag'],
          ai_platforms: ['web'],
          analyzed_at: '2026-12-02T10:00:00.000Z',
          analysis_failed: false,
        }),
      ]).expect(200);

      await putRepos([
        makeRepo(1, {
          analysis_failed: false,
          analysis_reset_at: '2026-12-02T10:05:00.000Z',
        }),
      ]).expect(200);

      let [repo1] = await getRepos();
      expect(repo1).toMatchObject({
        ai_summary: null,
        ai_tags: [],
        ai_platforms: [],
        analyzed_at: null,
        analysis_failed: false,
        analysis_reset_at: '2026-12-02T10:05:00.000Z',
      });

      // Device B pushes a stale snapshot with analyzed_at <= analysis_reset_at
      await putRepos([
        makeRepo(1, {
          ai_summary: 'Resurrected summary',
          ai_tags: ['stale'],
          ai_platforms: ['cli'],
          analyzed_at: '2026-12-02T10:00:00.000Z',
          analysis_failed: true,
        }),
      ]).expect(200);

      [repo1] = await getRepos();
      expect(repo1).toMatchObject({
        ai_summary: null,
        ai_tags: [],
        ai_platforms: [],
        analyzed_at: null,
        analysis_failed: false,
        analysis_reset_at: '2026-12-02T10:05:00.000Z',
      });

      // Ordinary metadata push without analysis_reset_at preserves persisted analysis_reset_at
      await putRepos([
        makeRepo(1, { stargazers_count: 888 }),
      ]).expect(200);
      [repo1] = await getRepos();
      expect(repo1.stargazers_count).toBe(888);
      expect(repo1.analysis_reset_at).toBe('2026-12-02T10:05:00.000Z');

      // Older analysis_reset_at does not overwrite newer analysis_reset_at
      await putRepos([
        makeRepo(1, { analysis_reset_at: '2026-12-02T10:03:00.000Z' }),
      ]).expect(200);
      [repo1] = await getRepos();
      expect(repo1.analysis_reset_at).toBe('2026-12-02T10:05:00.000Z');

      // Strictly newer analysis (10:10 > 10:05) writes normally
      await putRepos([
        makeRepo(1, {
          ai_summary: 'Fresh analysis after reset',
          ai_tags: ['fresh'],
          ai_platforms: ['mac'],
          analyzed_at: '2026-12-02T10:10:00.000Z',
          analysis_failed: false,
        }),
      ]).expect(200);
      [repo1] = await getRepos();
      expect(repo1).toMatchObject({
        ai_summary: 'Fresh analysis after reset',
        ai_tags: ['fresh'],
        ai_platforms: ['mac'],
        analyzed_at: '2026-12-02T10:10:00.000Z',
        analysis_failed: false,
        analysis_reset_at: '2026-12-02T10:05:00.000Z',
      });
    });

    it('adds analysis_reset_at column when migrating an existing v4 database to v5', async () => {
      const Database = (await import('better-sqlite3')).default;
      const migrations = await import('../../src/db/migrations.js');
      const legacyDb = new Database(':memory:');
      try {
        legacyDb.exec(`
          CREATE TABLE schema_version (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')));
          INSERT INTO schema_version (version) VALUES (4);
          CREATE TABLE repositories (id INTEGER PRIMARY KEY, name TEXT NOT NULL, full_name TEXT NOT NULL UNIQUE, html_url TEXT NOT NULL, owner_login TEXT NOT NULL);
        `);
        migrations.runMigrations(legacyDb);
        const columns = legacyDb.prepare('PRAGMA table_info(repositories)').all() as Array<{ name: string }>;
        expect(columns.some((c) => c.name === 'analysis_reset_at')).toBe(true);
        const versionRow = legacyDb.prepare('SELECT MAX(version) as version FROM schema_version').get() as { version: number };
        expect(versionRow.version).toBe(5);
      } finally {
        legacyDb.close();
      }
    });
  });
});

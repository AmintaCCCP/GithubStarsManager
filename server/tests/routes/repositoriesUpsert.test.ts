import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-repos-upsert-'));
process.env.DB_PATH = path.join(tmpDir, 'data.db');
process.env.ENCRYPTION_KEY = 'a'.repeat(64);
process.env.API_SECRET = 'test-repos-upsert-secret';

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

function makeRepo(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: `repo-${id}`,
    full_name: `owner/repo-${id}`,
    description: `Description ${id}`,
    html_url: `https://github.com/owner/repo-${id}`,
    stargazers_count: id * 10,
    language: 'TypeScript',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-02T00:00:00.000Z',
    pushed_at: '2026-01-03T00:00:00.000Z',
    starred_at: '2026-01-04T00:00:00.000Z',
    owner: { login: 'owner', avatar_url: `https://avatars.githubusercontent.com/u/${id}` },
    topics: ['ts'],
    ai_summary: `Summary ${id}`,
    ai_tags: ['tag-a'],
    ai_platforms: ['web'],
    analyzed_at: '2026-01-05T00:00:00.000Z',
    analysis_failed: false,
    custom_description: null,
    custom_tags: [],
    custom_category: null,
    category_locked: false,
    description_display: null,
    tags_display: null,
    last_edited: null,
    subscribed_to_releases: false,
    vector_indexed_at: null,
    license: 'MIT',
    vector_indexed_license: null,
    ...overrides,
  };
}

function makeRelease(id: number, repoId: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    tag_name: `v1.0.${id}`,
    name: `Release ${id}`,
    body: `Notes ${id}`,
    html_url: `https://github.com/owner/repo-${repoId}/releases/tag/v1.0.${id}`,
    published_at: '2026-01-01T00:00:00.000Z',
    prerelease: false,
    draft: false,
    is_read: false,
    assets: [{ id: id * 10, name: `app-${id}.zip`, size: 1024 }],
    repository: { id: repoId, full_name: `owner/repo-${repoId}`, name: `repo-${repoId}` },
    zipball_url: null,
    tarball_url: null,
    ...overrides,
  };
}

describeIfDb('Incremental and full sync SQLite behavior (repositories & releases)', () => {
  let app: express.Express;
  let conn: typeof import('../../src/db/connection.js');
  let syncRev: typeof import('../../src/services/syncRevisions.js');

  beforeAll(async () => {
    conn = await import('../../src/db/connection.js');
    syncRev = await import('../../src/services/syncRevisions.js');
    const migrations = await import('../../src/db/migrations.js');
    const { default: repositoriesRouter } = await import('../../src/routes/repositories.js');
    const { default: releasesRouter } = await import('../../src/routes/releases.js');

    const db = conn.getDb();
    migrations.runMigrations(db);

    app = express();
    app.use(express.json({ limit: '50mb' }));
    app.use(repositoriesRouter);
    app.use(releasesRouter);
  });

  beforeEach(() => {
    const db = conn.getDb();
    db.exec('DELETE FROM releases; DELETE FROM repositories;');
  });

  afterAll(() => {
    try {
      conn.closeDb();
    } catch {
      /* ignore */
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('skips physical writes and trigger increments for unchanged repository rows', async () => {
    const db = conn.getDb();
    const repos = Array.from({ length: 50 }, (_, i) => makeRepo(i + 1));

    await request(app)
      .put('/api/repositories')
      .send({ repositories: repos, isFullSync: true })
      .expect(200);

    const revAfterSeed = syncRev.getSyncRevisions(db).repos;

    // Re-sending identical rows must fire 0 triggers
    await request(app)
      .put('/api/repositories')
      .send({ repositories: repos, isFullSync: true })
      .expect(200);
    expect(syncRev.getSyncRevisions(db).repos).toBe(revAfterSeed);

    // Modifying 1 row out of 50 must fire exactly 1 trigger (not 50)
    const edited = repos.map((repo) =>
      repo.id === 10 ? { ...repo, custom_description: 'Updated description' } : repo,
    );
    await request(app)
      .put('/api/repositories')
      .send({ repositories: edited, isFullSync: true })
      .expect(200);
    expect(syncRev.getSyncRevisions(db).repos).toBe(revAfterSeed + 1);
  });

  it('supports isFullSync: false incremental upsert without deleting other repositories', async () => {
    const repos = [makeRepo(1), makeRepo(2), makeRepo(3)];
    await request(app)
      .put('/api/repositories')
      .send({ repositories: repos, isFullSync: true })
      .expect(200);

    await request(app)
      .put('/api/repositories')
      .send({
        repositories: [makeRepo(2, { custom_description: 'Delta edit' })],
        isFullSync: false,
      })
      .expect(200);

    const res = await request(app).get('/api/repositories?limit=100').expect(200);
    expect(res.body.total).toBe(3);
    const repo2 = res.body.repositories.find((r: { id: number }) => r.id === 2);
    expect(repo2.custom_description).toBe('Delta edit');
  });

  it('preserves column merge semantics (licenseProvided, vector_indexed_license, non-empty ai_*) with WHERE predicates', async () => {
    const db = conn.getDb();
    await request(app)
      .put('/api/repositories')
      .send({
        repositories: [
          makeRepo(1, {
            ai_summary: 'Existing summary',
            ai_tags: ['keep-tag'],
            ai_platforms: ['macos'],
            analyzed_at: '2026-01-05T00:00:00.000Z',
            last_edited: '2026-01-06T00:00:00.000Z',
            license: 'Apache-2.0',
            vector_indexed_license: 'Apache-2.0',
          }),
        ],
        isFullSync: false,
      })
      .expect(200);

    const revAfterSeed = syncRev.getSyncRevisions(db).repos;

    // Omitting license and sending empty ai_* / different vector_indexed_license must preserve stored values and fire 0 triggers
    const omittedLicenseRepo = makeRepo(1, {
      ai_summary: '',
      ai_tags: [],
      ai_platforms: [],
      analyzed_at: '',
      last_edited: '',
      vector_indexed_license: 'MIT',
    });
    delete (omittedLicenseRepo as Record<string, unknown>).license;

    await request(app)
      .put('/api/repositories')
      .send({ repositories: [omittedLicenseRepo], isFullSync: false })
      .expect(200);

    expect(syncRev.getSyncRevisions(db).repos).toBe(revAfterSeed);

    const res1 = await request(app).get('/api/repositories?limit=10').expect(200);
    expect(res1.body.repositories[0].ai_summary).toBe('Existing summary');
    expect(res1.body.repositories[0].ai_tags).toEqual(['keep-tag']);
    expect(res1.body.repositories[0].license).toBe('Apache-2.0');
    expect(res1.body.repositories[0].vector_indexed_license).toBe('Apache-2.0');

    // Explicit license: null must clear stored license and increment revision by 1
    await request(app)
      .put('/api/repositories')
      .send({ repositories: [makeRepo(1, { license: null })], isFullSync: false })
      .expect(200);

    expect(syncRev.getSyncRevisions(db).repos).toBe(revAfterSeed + 1);
    const res2 = await request(app).get('/api/repositories?limit=10').expect(200);
    expect(res2.body.repositories[0].license).toBeNull();
    expect(res2.body.repositories[0].vector_indexed_license).toBe('Apache-2.0');
  });

  it('preserves omitted adoption metadata, clears it on explicit null, and skips no-op normalized writes', async () => {
    const db = conn.getDb();
    const seeded = makeRepo(1, {
      adoption_status: 'in_use',
      adoption_updated_at: '2026-02-01T00:00:00.000Z',
      starred_version: 'v1.0.0',
      adoption_note_version: 'notes-v1',
    });

    await request(app)
      .put('/api/repositories')
      .send({ repositories: [seeded], isFullSync: false })
      .expect(200);
    const revAfterSeed = syncRev.getSyncRevisions(db).repos;

    // Omitting adoption fields preserves stored values and is a no-op.
    await request(app)
      .put('/api/repositories')
      .send({ repositories: [makeRepo(1)], isFullSync: false })
      .expect(200);
    expect(syncRev.getSyncRevisions(db).repos).toBe(revAfterSeed);

    const afterOmit = await request(app).get('/api/repositories?limit=10').expect(200);
    expect(afterOmit.body.repositories[0]).toMatchObject({
      adoption_status: 'in_use',
      adoption_updated_at: '2026-02-01T00:00:00.000Z',
      starred_version: 'v1.0.0',
      adoption_note_version: 'notes-v1',
    });

    // Values that normalize to the stored values must not trigger a physical write.
    await request(app)
      .put('/api/repositories')
      .send({
        repositories: [
          makeRepo(1, {
            adoption_status: 'in_use',
            adoption_updated_at: ' 2026-02-01T00:00:00.000Z ',
            starred_version: ' v1.0.0 ',
            adoption_note_version: ' notes-v1 ',
          }),
        ],
        isFullSync: false,
      })
      .expect(200);
    expect(syncRev.getSyncRevisions(db).repos).toBe(revAfterSeed);

    // Explicit null clears all four fields.
    await request(app)
      .put('/api/repositories')
      .send({
        repositories: [
          makeRepo(1, {
            adoption_status: null,
            adoption_updated_at: null,
            starred_version: null,
            adoption_note_version: null,
          }),
        ],
        isFullSync: false,
      })
      .expect(200);
    expect(syncRev.getSyncRevisions(db).repos).toBe(revAfterSeed + 1);

    const clearedRow = db
      .prepare(
        'SELECT adoption_status, adoption_updated_at, starred_version, adoption_note_version FROM repositories WHERE id = 1',
      )
      .get();
    expect(clearedRow).toEqual({
      adoption_status: null,
      adoption_updated_at: null,
      starred_version: null,
      adoption_note_version: null,
    });

    const patchRes = await request(app)
      .patch('/api/repositories/1')
      .send({
        adoption_status: 'reference',
        adoption_updated_at: '2026-03-01T00:00:00.000Z',
        starred_version: 'v2.0.0',
        adoption_note_version: 'v2.0.0',
      })
      .expect(200);
    expect(patchRes.body).toMatchObject({
      adoption_status: 'reference',
      adoption_updated_at: '2026-03-01T00:00:00.000Z',
      starred_version: 'v2.0.0',
      adoption_note_version: 'v2.0.0',
    });
    expect(syncRev.getSyncRevisions(db).repos).toBe(revAfterSeed + 2);
  });

  it('completes full sync (isFullSync: true) with 33,000+ repository IDs without SQLite variable-limit error', async () => {
    const db = conn.getDb();

    // Seed an obsolete repo + release that must be deleted by full sync
    await request(app)
      .put('/api/repositories')
      .send({ repositories: [makeRepo(999999)], isFullSync: false })
      .expect(200);
    await request(app)
      .put('/api/releases')
      .send({ releases: [makeRelease(888888, 999999)] })
      .expect(200);

    const totalCount = 33000;
    const bulkRepos = Array.from({ length: totalCount }, (_, i) => ({
      id: i + 1,
      name: `r${i + 1}`,
      full_name: `o/r${i + 1}`,
      html_url: `https://github.com/o/r${i + 1}`,
      stargazers_count: 1,
      owner: { login: 'o', avatar_url: 'https://example.com/a.png' },
    }));

    const res = await request(app)
      .put('/api/repositories')
      .send({ repositories: bulkRepos, isFullSync: true })
      .expect(200);

    expect(res.body.upserted).toBe(totalCount);

    const countRow = db.prepare('SELECT COUNT(*) as total FROM repositories').get() as {
      total: number;
    };
    expect(countRow.total).toBe(totalCount);
    const obsoleteRepo = db.prepare('SELECT id FROM repositories WHERE id = 999999').get();
    expect(obsoleteRepo).toBeUndefined();
    const obsoleteRelease = db.prepare('SELECT id FROM releases WHERE id = 888888').get();
    expect(obsoleteRelease).toBeUndefined();
  }, 30000);

  it('skips physical writes and trigger increments for unchanged release rows and preserves is_read semantics', async () => {
    const db = conn.getDb();
    const releases = Array.from({ length: 50 }, (_, i) => makeRelease(i + 1, 1));

    await request(app).put('/api/releases').send({ releases }).expect(200);
    const revAfterSeed = syncRev.getSyncRevisions(db).releases;

    // Re-sending identical releases fires 0 triggers
    await request(app).put('/api/releases').send({ releases }).expect(200);
    expect(syncRev.getSyncRevisions(db).releases).toBe(revAfterSeed);

    // PATCH /api/releases/:id updates 1 row and increments revision by 1
    await request(app).patch('/api/releases/5').send({ is_read: true }).expect(200);
    expect(syncRev.getSyncRevisions(db).releases).toBe(revAfterSeed + 1);

    // Re-sending PATCH with same is_read fires 0 triggers
    await request(app).patch('/api/releases/5').send({ is_read: true }).expect(200);
    expect(syncRev.getSyncRevisions(db).releases).toBe(revAfterSeed + 1);

    // PUT /api/releases without explicit is_read preserves is_read = true and fires 0 triggers
    const withoutIsRead = releases.map((r) => {
      const copy = { ...r } as Record<string, unknown>;
      delete copy.is_read;
      return copy;
    });
    await request(app).put('/api/releases').send({ releases: withoutIsRead }).expect(200);
    expect(syncRev.getSyncRevisions(db).releases).toBe(revAfterSeed + 1);

    const row = db.prepare('SELECT is_read FROM releases WHERE id = 5').get() as {
      is_read: number;
    };
    expect(row.is_read).toBe(1);

    // Editing 1 release metadata field fires exactly 1 trigger
    const edited = withoutIsRead.map((r) => (r.id === 7 ? { ...r, name: 'Updated Release 7' } : r));
    await request(app).put('/api/releases').send({ releases: edited }).expect(200);
    expect(syncRev.getSyncRevisions(db).releases).toBe(revAfterSeed + 2);
  });

  it('batch-deletes repositories and cascades release deletion in one transaction while updating revisions and ETags', async () => {
    const db = conn.getDb();
    const repos = [makeRepo(1), makeRepo(2), makeRepo(3), makeRepo(4)];
    const releases = [
      makeRelease(101, 1),
      makeRelease(102, 2),
      makeRelease(103, 2),
      makeRelease(104, 3),
    ];

    await request(app)
      .put('/api/repositories')
      .send({ repositories: repos, isFullSync: true })
      .expect(200);
    await request(app).put('/api/releases').send({ releases }).expect(200);

    const initialReposGet = await request(app).get('/api/repositories?limit=100').expect(200);
    const initialReposEtag = initialReposGet.headers.etag;
    const initialReleasesGet = await request(app).get('/api/releases?limit=100').expect(200);
    const initialReleasesEtag = initialReleasesGet.headers.etag;
    const revBefore = syncRev.getSyncRevisions(db);

    // Delete repos 1, 2 (with duplicate 2) and already-absent 999
    const batchRes = await request(app)
      .post('/api/repositories/batch-delete')
      .send({ ids: [1, 2, 2, 999] })
      .expect(200);

    expect(batchRes.body).toEqual({ deleted: 2, releasesDeleted: 3 });

    const remainingRepos = db.prepare('SELECT id FROM repositories ORDER BY id').all() as Array<{
      id: number;
    }>;
    expect(remainingRepos.map((r) => r.id)).toEqual([3, 4]);

    const remainingReleases = db.prepare('SELECT id FROM releases ORDER BY id').all() as Array<{
      id: number;
    }>;
    expect(remainingReleases.map((r) => r.id)).toEqual([104]);

    const revAfter = syncRev.getSyncRevisions(db);
    expect(revAfter.repos).toBeGreaterThan(revBefore.repos);
    expect(revAfter.releases).toBeGreaterThan(revBefore.releases);

    // ETags must be invalidated
    await request(app)
      .get('/api/repositories?limit=100')
      .set('If-None-Match', initialReposEtag)
      .expect(200);
    await request(app)
      .get('/api/releases?limit=100')
      .set('If-None-Match', initialReleasesEtag)
      .expect(200);

    // Re-deleting already-absent IDs is idempotent and does not bump revisions
    const idempotentRes = await request(app)
      .post('/api/repositories/batch-delete')
      .send({ ids: [1, 2, 999] })
      .expect(200);
    expect(idempotentRes.body).toEqual({ deleted: 0, releasesDeleted: 0 });
    expect(syncRev.getSyncRevisions(db).repos).toBe(revAfter.repos);
    expect(syncRev.getSyncRevisions(db).releases).toBe(revAfter.releases);

    // Empty ids array succeeds with 0 changes
    const emptyRes = await request(app)
      .post('/api/repositories/batch-delete')
      .send({ ids: [] })
      .expect(200);
    expect(emptyRes.body).toEqual({ deleted: 0, releasesDeleted: 0 });
  });

  it('rejects malformed payloads on POST /api/repositories/batch-delete with HTTP 400', async () => {
    await request(app).post('/api/repositories/batch-delete').send({}).expect(400);
    await request(app).post('/api/repositories/batch-delete').send({ ids: '1,2' }).expect(400);
    await request(app)
      .post('/api/repositories/batch-delete')
      .send({ ids: [1, 0] })
      .expect(400);
    await request(app)
      .post('/api/repositories/batch-delete')
      .send({ ids: [1, -5] })
      .expect(400);
    await request(app)
      .post('/api/repositories/batch-delete')
      .send({ ids: [1, 1.5] })
      .expect(400);
    await request(app)
      .post('/api/repositories/batch-delete')
      .send({ ids: [1, '2'] })
      .expect(400);
  });

  it('batch-updates release read status in one transaction, reports missing IDs, and preserves revision/ETag semantics', async () => {
    const db = conn.getDb();
    const releases = [
      makeRelease(10, 1, { is_read: false }),
      makeRelease(20, 1, { is_read: false }),
      makeRelease(30, 1, { is_read: true }),
    ];
    await request(app).put('/api/releases').send({ releases }).expect(200);

    const initialGet = await request(app).get('/api/releases?limit=100').expect(200);
    const initialEtag = initialGet.headers.etag;
    const revBefore = syncRev.getSyncRevisions(db).releases;

    const batchRes = await request(app)
      .post('/api/releases/batch-read')
      .send({
        updates: [
          { id: 10, is_read: true },
          { id: 20, is_read: false }, // unchanged
          { id: 30, is_read: false },
          { id: 999, is_read: true }, // missing
        ],
      })
      .expect(200);

    expect(batchRes.body).toEqual({ updated: 2, missingIds: [999] });

    const rows = db.prepare('SELECT id, is_read FROM releases ORDER BY id').all() as Array<{
      id: number;
      is_read: number;
    }>;
    expect(rows).toEqual([
      { id: 10, is_read: 1 },
      { id: 20, is_read: 0 },
      { id: 30, is_read: 0 },
    ]);

    // 2 rows changed in one transaction -> transaction-level revision increments by 1
    expect(syncRev.getSyncRevisions(db).releases).toBe(revBefore + 1);
    await request(app).get('/api/releases?limit=100').set('If-None-Match', initialEtag).expect(200);

    // Re-sending identical read states does not bump revision
    const noopRes = await request(app)
      .post('/api/releases/batch-read')
      .send({
        updates: [
          { id: 10, is_read: true },
          { id: 30, is_read: false },
        ],
      })
      .expect(200);
    expect(noopRes.body).toEqual({ updated: 0, missingIds: [] });
    expect(syncRev.getSyncRevisions(db).releases).toBe(revBefore + 1);
  });

  it('rejects malformed payloads on POST /api/releases/batch-read with HTTP 400', async () => {
    await request(app).post('/api/releases/batch-read').send({}).expect(400);
    await request(app).post('/api/releases/batch-read').send({ updates: 'bad' }).expect(400);
    await request(app)
      .post('/api/releases/batch-read')
      .send({ updates: [null] })
      .expect(400);
    await request(app)
      .post('/api/releases/batch-read')
      .send({ updates: [{ id: 0, is_read: true }] })
      .expect(400);
    await request(app)
      .post('/api/releases/batch-read')
      .send({ updates: [{ id: -1, is_read: true }] })
      .expect(400);
    await request(app)
      .post('/api/releases/batch-read')
      .send({ updates: [{ id: 1.5, is_read: true }] })
      .expect(400);
    await request(app)
      .post('/api/releases/batch-read')
      .send({ updates: [{ id: 1, is_read: 'yes' }] })
      .expect(400);
    await request(app)
      .post('/api/releases/batch-read')
      .send({ updates: [{ id: 1 }] })
      .expect(400);
  });
});

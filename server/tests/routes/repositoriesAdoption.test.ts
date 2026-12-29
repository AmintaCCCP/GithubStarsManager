import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { classifyLicense } from '../../src/mcp/repoSearch.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-repos-adoption-'));
process.env.DB_PATH = path.join(tmpDir, 'data.db');
process.env.ENCRYPTION_KEY = 'b'.repeat(64);
process.env.API_SECRET = 'test-repos-adoption-secret';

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
    stargazers_count: 100,
    language: 'TypeScript',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-02T00:00:00.000Z',
    pushed_at: '2026-01-03T00:00:00.000Z',
    starred_at: '2026-01-04T00:00:00.000Z',
    owner: { login: 'owner', avatar_url: `https://avatars.githubusercontent.com/u/${id}` },
    topics: ['ts'],
    license: 'MIT',
    ...overrides,
  };
}

describe('server classifyLicense parity', () => {
  it('classifies permissive, weak-copyleft, strong-copyleft, and unknown licenses consistently', () => {
    expect(classifyLicense('MIT')).toBe('permissive');
    expect(classifyLicense('Apache-2.0')).toBe('permissive');
    expect(classifyLicense('LGPL-3.0-only')).toBe('weak-copyleft');
    expect(classifyLicense('MPL-2.0')).toBe('weak-copyleft');
    expect(classifyLicense('GPL-3.0-or-later')).toBe('strong-copyleft');
    expect(classifyLicense('AGPL-3.0-only')).toBe('strong-copyleft');
    expect(classifyLicense('NOASSERTION')).toBe('unknown-or-custom');
    expect(classifyLicense(null)).toBe('unknown-or-custom');
  });
});

describeIfDb('SQLite adoption lifecycle columns & PATCH persistence', () => {
  let app: express.Express;
  let conn: typeof import('../../src/db/connection.js');

  beforeAll(async () => {
    conn = await import('../../src/db/connection.js');
    const migrations = await import('../../src/db/migrations.js');
    const { default: repositoriesRouter } = await import('../../src/routes/repositories.js');

    const db = conn.getDb();
    migrations.runMigrations(db);

    app = express();
    app.use(express.json({ limit: '50mb' }));
    app.use(repositoriesRouter);
  });

  beforeEach(() => {
    const db = conn.getDb();
    db.exec('DELETE FROM repositories;');
  });

  afterAll(() => {
    try {
      conn.closeDb();
    } catch {
      /* ignore */
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('persists adoption_status, adoption_updated_at, starred_version, and adoption_note_version via PUT and PATCH', async () => {
    const putRes = await request(app)
      .put('/api/repositories')
      .send({
        repositories: [
          makeRepo(1, {
            adoption_status: 'evaluating',
            adoption_updated_at: '2026-02-01T12:00:00.000Z',
            starred_version: 'v1.4.0',
            adoption_note_version: 'v1.4.0',
          }),
        ],
      });
    expect(putRes.status).toBe(200);

    const getRes1 = await request(app).get('/api/repositories');
    expect(getRes1.status).toBe(200);
    expect(getRes1.body.repositories).toHaveLength(1);
    expect(getRes1.body.repositories[0].adoption_status).toBe('evaluating');
    expect(getRes1.body.repositories[0].adoption_updated_at).toBe('2026-02-01T12:00:00.000Z');
    expect(getRes1.body.repositories[0].starred_version).toBe('v1.4.0');
    expect(getRes1.body.repositories[0].adoption_note_version).toBe('v1.4.0');

    const patchRes = await request(app).patch('/api/repositories/1').send({
      adoption_status: 'in_use',
      adoption_updated_at: '2026-02-10T08:30:00.000Z',
      starred_version: 'v2.0.0',
    });
    expect(patchRes.status).toBe(200);

    const getRes2 = await request(app).get('/api/repositories');
    expect(getRes2.status).toBe(200);
    expect(getRes2.body.repositories[0].adoption_status).toBe('in_use');
    expect(getRes2.body.repositories[0].adoption_updated_at).toBe('2026-02-10T08:30:00.000Z');
    expect(getRes2.body.repositories[0].starred_version).toBe('v2.0.0');
  });

  it('migrates a v7 database without adoption columns and accepts PUT/PATCH against it', async () => {
    const Database = (await import('better-sqlite3')).default;
    const { initializeSchema } = await import('../../src/db/schema.js');
    const { runMigrations } = await import('../../src/db/migrations.js');
    const { default: repositoriesRouter } = await import('../../src/routes/repositories.js');
    const legacyDb = new Database(':memory:');

    try {
      initializeSchema(legacyDb);
      for (const column of [
        'adoption_status',
        'adoption_updated_at',
        'starred_version',
        'adoption_note_version',
      ]) {
        legacyDb.exec(`ALTER TABLE repositories DROP COLUMN ${column}`);
      }
      legacyDb.prepare('INSERT OR REPLACE INTO schema_version (version) VALUES (?)').run(7);
      legacyDb.pragma('user_version = 7');

      runMigrations(legacyDb);

      expect(legacyDb.pragma('user_version', { simple: true })).toBe(8);
      const schemaVersionRow = legacyDb
        .prepare('SELECT MAX(version) as version FROM schema_version')
        .get() as { version: number };
      expect(schemaVersionRow.version).toBe(8);
      const columns = (legacyDb.pragma('table_info(repositories)') as Array<{ name: string }>).map(
        (column) => column.name,
      );
      expect(columns).toEqual(
        expect.arrayContaining([
          'adoption_status',
          'adoption_updated_at',
          'starred_version',
          'adoption_note_version',
        ]),
      );

      const migrationApp = express();
      migrationApp.use(express.json({ limit: '50mb' }));
      migrationApp.use((_req, _res, next) => {
        conn.runWithDbInstance(legacyDb, next);
      });
      migrationApp.use(repositoriesRouter);

      await request(migrationApp)
        .put('/api/repositories')
        .send({
          repositories: [
            makeRepo(1, {
              adoption_status: 'evaluating',
              adoption_updated_at: '2026-02-01T12:00:00.000Z',
              starred_version: 'v1.4.0',
              adoption_note_version: 'v1.4.0',
            }),
          ],
        })
        .expect(200);
      const putRes = await request(migrationApp).get('/api/repositories').expect(200);
      expect(putRes.body.repositories[0]).toMatchObject({
        adoption_status: 'evaluating',
        adoption_updated_at: '2026-02-01T12:00:00.000Z',
        starred_version: 'v1.4.0',
        adoption_note_version: 'v1.4.0',
      });

      const patchRes = await request(migrationApp)
        .patch('/api/repositories/1')
        .send({
          adoption_status: 'in_use',
          starred_version: 'v2.0.0',
        })
        .expect(200);
      expect(patchRes.body).toMatchObject({
        adoption_status: 'in_use',
        starred_version: 'v2.0.0',
      });
    } finally {
      legacyDb.close();
    }
  });
});

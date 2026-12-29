import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type DatabaseType from 'better-sqlite3';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-migrations-fastpath-'));
process.env.DB_PATH = path.join(tmpDir, 'data.db');
process.env.ENCRYPTION_KEY = 'd'.repeat(64);
process.env.API_SECRET = 'test-migrations-secret';

async function loadSqlite(): Promise<typeof DatabaseType | null> {
  try {
    const mod = await import('better-sqlite3');
    const db = new mod.default(':memory:');
    db.close();
    return mod.default;
  } catch {
    return null;
  }
}

const BetterSqlite3 = await loadSqlite();
const describeIfDb = BetterSqlite3 ? describe : describe.skip;

describeIfDb('SQLite PRAGMA user_version fast-path and profile DB DDL skip', () => {
  const openDbs: DatabaseType.Database[] = [];

  function openMemoryDb(): DatabaseType.Database {
    const db = new BetterSqlite3!(':memory:');
    openDbs.push(db);
    return db;
  }

  afterEach(async () => {
    const conn = await import('../../src/db/connection.js');
    conn.closeDb();
    while (openDbs.length > 0) {
      const db = openDbs.pop();
      if (db && db.open) {
        db.close();
      }
    }
    vi.restoreAllMocks();
  });

  it('initializes a brand-new profile DB with full schema, indexes, schema_version=8, and PRAGMA user_version=8', async () => {
    const conn = await import('../../src/db/connection.js');
    const profileDb = conn.acquireProfileDb('p_fresh_init');
    try {
      const userVersion = profileDb.pragma('user_version', { simple: true });
      expect(userVersion).toBe(8);

      const schemaVersionRow = profileDb
        .prepare('SELECT MAX(version) as version FROM schema_version')
        .get() as { version: number };
      expect(schemaVersionRow.version).toBe(8);

      const tables = (
        profileDb.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{
          name: string;
        }>
      ).map((r) => r.name);
      expect(tables).toEqual(
        expect.arrayContaining([
          'repositories',
          'releases',
          'ai_configs',
          'webdav_configs',
          'settings',
          'sync_revisions',
          'schema_version',
        ]),
      );

      const repoCols = (
        profileDb.pragma('table_info(repositories)') as Array<{ name: string }>
      ).map((c) => c.name);
      expect(repoCols).toEqual(
        expect.arrayContaining([
          'description_display',
          'tags_display',
          'custom_alias',
          'custom_notes',
          'adoption_status',
          'adoption_updated_at',
          'starred_version',
          'adoption_note_version',
        ]),
      );
    } finally {
      conn.releaseProfileDb('p_fresh_init');
    }
  });

  it('backfills PRAGMA user_version on legacy v8 DB (user_version=0) and short-circuits with 0 DDL on second call', async () => {
    const { initializeSchema } = await import('../../src/db/schema.js');
    const { runMigrations } = await import('../../src/db/migrations.js');

    const db = openMemoryDb();
    initializeSchema(db);
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_version (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT OR REPLACE INTO schema_version (version) VALUES (8);
    `);
    expect(db.pragma('user_version', { simple: true })).toBe(0);

    // First call checks schema_version and backfills user_version = 8
    runMigrations(db);
    expect(db.pragma('user_version', { simple: true })).toBe(8);

    // Second call must hit PRAGMA user_version fast-path: zero exec and zero prepare calls
    const execSpy = vi.spyOn(db, 'exec');
    const prepareSpy = vi.spyOn(db, 'prepare');
    runMigrations(db);

    expect(execSpy).not.toHaveBeenCalled();
    expect(prepareSpy).not.toHaveBeenCalled();
  });

  it('executes 0 DDL / PRAGMA table_info / DROP TRIGGER statements on cold reopen and LRU eviction reopen', async () => {
    const conn = await import('../../src/db/connection.js');
    const schemaMod = await import('../../src/db/schema.js');

    // Step 1: Create profile DB and close all handles (cold reopen test)
    const firstDb = conn.acquireProfileDb('p_reopen_zero_ddl');
    firstDb
      .prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
      .run('marker', 'ok');
    conn.releaseProfileDb('p_reopen_zero_ddl');
    conn.closeDb();

    // Spy on initializeSchema and BetterSqlite3.prototype.exec/pragma/prepare during reopen
    const initSchemaSpy = vi.spyOn(schemaMod, 'initializeSchema');
    const execSpy = vi.spyOn(BetterSqlite3!.prototype, 'exec');
    const pragmaSpy = vi.spyOn(BetterSqlite3!.prototype, 'pragma');

    const reopenedDb = conn.acquireProfileDb('p_reopen_zero_ddl');
    try {
      expect(initSchemaSpy).not.toHaveBeenCalled();
      expect(execSpy).not.toHaveBeenCalled();

      const pragmaCalls = pragmaSpy.mock.calls.map(([sql]) => String(sql).toLowerCase());
      expect(pragmaCalls.some((s) => s.includes('table_info'))).toBe(false);
      expect(pragmaCalls).toContain('user_version');

      const row = reopenedDb.prepare('SELECT value FROM settings WHERE key = ?').get('marker') as {
        value: string;
      };
      expect(row.value).toBe('ok');
    } finally {
      conn.releaseProfileDb('p_reopen_zero_ddl');
    }

    // Step 2: Force LRU eviction (> 16 other profiles) then reopen p_reopen_zero_ddl
    for (let i = 1; i <= 17; i++) {
      const id = `p_evict_filler_${i}`;
      conn.acquireProfileDb(id);
      conn.releaseProfileDb(id);
    }

    initSchemaSpy.mockClear();
    execSpy.mockClear();
    pragmaSpy.mockClear();

    const afterEvictDb = conn.acquireProfileDb('p_reopen_zero_ddl');
    try {
      expect(initSchemaSpy).not.toHaveBeenCalled();
      expect(execSpy).not.toHaveBeenCalled();
      const pragmaCalls = pragmaSpy.mock.calls.map(([sql]) => String(sql).toLowerCase());
      expect(pragmaCalls.some((s) => s.includes('table_info'))).toBe(false);
      expect(afterEvictDb.pragma('user_version', { simple: true })).toBe(8);
    } finally {
      conn.releaseProfileDb('p_reopen_zero_ddl');
    }
  });

  it('upgrades a v6 database incrementally to v8 and updates both schema_version and user_version', async () => {
    const { initializeSchema } = await import('../../src/db/schema.js');
    const { runMigrations } = await import('../../src/db/migrations.js');

    const db = openMemoryDb();
    initializeSchema(db);
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_version (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO schema_version (version) VALUES (1), (2), (3), (4), (5), (6);
    `);
    db.pragma('user_version = 6');

    runMigrations(db);

    const schemaVersionRow = db
      .prepare('SELECT MAX(version) as version FROM schema_version')
      .get() as { version: number };
    expect(schemaVersionRow.version).toBe(8);
    expect(db.pragma('user_version', { simple: true })).toBe(8);
  });

  it('upgrades a legacy v1 database and backfills tables/columns that only initializeSchema creates', async () => {
    const { runMigrations } = await import('../../src/db/migrations.js');

    const db = openMemoryDb();
    db.exec(`
      CREATE TABLE schema_version (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE repositories (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        full_name TEXT NOT NULL UNIQUE,
        html_url TEXT NOT NULL,
        stargazers_count INTEGER DEFAULT 0,
        language TEXT,
        owner_login TEXT NOT NULL,
        custom_category TEXT
      );
      CREATE TABLE releases (
        id INTEGER PRIMARY KEY,
        tag_name TEXT NOT NULL,
        published_at TEXT,
        repo_id INTEGER NOT NULL,
        repo_full_name TEXT NOT NULL,
        repo_name TEXT NOT NULL,
        is_read INTEGER DEFAULT 0
      );
      CREATE TABLE webdav_configs (id TEXT PRIMARY KEY);
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
      INSERT INTO schema_version (version) VALUES (1);
    `);

    runMigrations(db);

    expect(db.pragma('user_version', { simple: true })).toBe(8);
    const tables = (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{
        name: string;
      }>
    ).map((r) => r.name);
    expect(tables).toEqual(
      expect.arrayContaining(['embedding_configs', 'vector_search_configs', 'sync_revisions']),
    );
    const repoCols = (db.pragma('table_info(repositories)') as Array<{ name: string }>).map(
      (c) => c.name,
    );
    expect(repoCols).toEqual(
      expect.arrayContaining([
        'license',
        'vector_indexed_at',
        'vector_indexed_license',
        'custom_alias',
        'custom_notes',
        'adoption_status',
        'adoption_updated_at',
        'starred_version',
        'adoption_note_version',
      ]),
    );
    const releaseCols = (db.pragma('table_info(releases)') as Array<{ name: string }>).map(
      (c) => c.name,
    );
    expect(releaseCols).toEqual(expect.arrayContaining(['zipball_url', 'tarball_url']));
    const aiCols = (db.pragma('table_info(ai_configs)') as Array<{ name: string }>).map(
      (c) => c.name,
    );
    expect(aiCols).toEqual(expect.arrayContaining(['reasoning_effort', 'mimo_plan']));
  });
});

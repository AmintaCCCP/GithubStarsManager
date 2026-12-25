import { describe, it, expect, afterEach } from 'vitest';
import type DatabaseType from 'better-sqlite3';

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

const EXPECTED_REPO_INDEXES = [
  'idx_repositories_stars_full_name_nocase',
  'idx_repositories_category_stars_full_name_nocase',
  'idx_repositories_language_stars_full_name_nocase',
  'idx_repositories_full_name_nocase',
] as const;

const DROPPED_LEGACY_REPO_INDEXES = ['idx_repositories_stargazers_count'] as const;

const EXPECTED_RELEASE_INDEXES = [
  'idx_releases_published_at',
  'idx_releases_repo_id_published_at',
  'idx_releases_is_read_published_at',
] as const;

const ALL_EXPECTED_INDEXES = [...EXPECTED_REPO_INDEXES, ...EXPECTED_RELEASE_INDEXES] as const;

interface IndexListRow {
  seq: number;
  name: string;
  unique: number;
  origin: string;
  partial: number;
}

interface QueryPlanRow {
  id: number;
  parent: number;
  notused: number;
  detail: string;
}

function getIndexList(
  db: DatabaseType.Database,
  table: 'repositories' | 'releases',
): IndexListRow[] {
  return db.prepare(`PRAGMA index_list('${table}')`).all() as IndexListRow[];
}

function getQueryPlanDetails(
  db: DatabaseType.Database,
  sql: string,
  params: unknown[] = [],
): string[] {
  const rows = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as QueryPlanRow[];
  return rows.map((r) => r.detail);
}

function createLegacyV3Schema(db: DatabaseType.Database): void {
  db.exec(`
    CREATE TABLE schema_version (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE repositories (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      full_name TEXT NOT NULL UNIQUE,
      description TEXT,
      html_url TEXT NOT NULL,
      stargazers_count INTEGER DEFAULT 0,
      language TEXT,
      created_at TEXT,
      updated_at TEXT,
      pushed_at TEXT,
      starred_at TEXT,
      owner_login TEXT NOT NULL,
      owner_avatar_url TEXT,
      topics TEXT,
      ai_summary TEXT,
      ai_tags TEXT,
      ai_platforms TEXT,
      analyzed_at TEXT,
      analysis_failed INTEGER DEFAULT 0,
      custom_description TEXT,
      custom_tags TEXT,
      custom_category TEXT,
      category_locked INTEGER DEFAULT 0,
      description_display TEXT,
      tags_display TEXT,
      last_edited TEXT,
      subscribed_to_releases INTEGER DEFAULT 0,
      vector_indexed_at TEXT,
      license TEXT,
      vector_indexed_license TEXT
    );

    CREATE TABLE releases (
      id INTEGER PRIMARY KEY,
      tag_name TEXT NOT NULL,
      name TEXT,
      body TEXT,
      published_at TEXT,
      html_url TEXT,
      assets TEXT,
      repo_id INTEGER NOT NULL,
      repo_full_name TEXT NOT NULL,
      repo_name TEXT NOT NULL,
      prerelease INTEGER DEFAULT 0,
      draft INTEGER DEFAULT 0,
      is_read INTEGER DEFAULT 0,
      zipball_url TEXT,
      tarball_url TEXT
    );

    CREATE TABLE ai_configs (id TEXT PRIMARY KEY);
    CREATE TABLE webdav_configs (id TEXT PRIMARY KEY, custom_user_agent TEXT);
    CREATE TABLE embedding_configs (id TEXT PRIMARY KEY);
    CREATE TABLE vector_search_configs (id TEXT PRIMARY KEY);
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);

    INSERT INTO schema_version (version) VALUES (1), (2), (3);
  `);
}

function seedSampleData(db: DatabaseType.Database, repoCount = 200, releasesPerRepo = 4): void {
  const categories = ['frontend', 'backend', 'ai', 'devops', 'database', 'mobile', 'cli', 'infra'];
  const languages = ['TypeScript', 'Rust', 'Go', 'Python', 'Java', 'C++', 'Swift', 'Zig'];
  const insertRepo = db.prepare(`
    INSERT INTO repositories (id, name, full_name, html_url, stargazers_count, owner_login, custom_category, language)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertRelease = db.prepare(`
    INSERT INTO releases (id, tag_name, name, published_at, repo_id, repo_full_name, repo_name, is_read)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const seed = db.transaction(() => {
    let releaseId = 1;
    for (let i = 1; i <= repoCount; i++) {
      const owner = `owner${i % 25}`;
      const name = `repo-${i}`;
      const fullName = `${owner}/${name}`;
      insertRepo.run(
        i,
        name,
        fullName,
        `https://github.com/${fullName}`,
        (i * 37) % 10000,
        owner,
        categories[i % categories.length],
        languages[i % languages.length],
      );

      for (let j = 0; j < releasesPerRepo; j++) {
        const day = String((j % 28) + 1).padStart(2, '0');
        const month = String(((i + j) % 12) + 1).padStart(2, '0');
        const publishedAt = j === 0 && i % 20 === 0 ? null : `2026-${month}-${day}T12:00:00Z`;
        const isRead = releaseId % 5 === 0 ? 0 : 1;
        insertRelease.run(
          releaseId,
          `v1.${j}.0`,
          `Release 1.${j}.0`,
          publishedAt,
          i,
          fullName,
          name,
          isRead,
        );
        releaseId++;
      }
    }
  });
  seed();
}

describeIfDb('SQLite secondary indexes and migration v5', () => {
  const openDbs: DatabaseType.Database[] = [];

  function openMemoryDb(): DatabaseType.Database {
    const db = new BetterSqlite3!(':memory:');
    openDbs.push(db);
    return db;
  }

  afterEach(() => {
    while (openDbs.length > 0) {
      const db = openDbs.pop();
      if (db && db.open) {
        db.close();
      }
    }
  });

  it('creates all five non-unique secondary indexes in initializeSchema and is idempotent', async () => {
    const { initializeSchema } = await import('../../src/db/schema.js');
    const { runMigrations } = await import('../../src/db/migrations.js');

    const db = openMemoryDb();
    initializeSchema(db);
    // Repeated initialization must remain idempotent
    initializeSchema(db);
    runMigrations(db);
    runMigrations(db);

    const versionRow = db.prepare('SELECT MAX(version) as version FROM schema_version').get() as {
      version: number;
    };
    expect(versionRow.version).toBe(7);

    const repoIndexes = getIndexList(db, 'repositories');
    const releaseIndexes = getIndexList(db, 'releases');

    for (const indexName of EXPECTED_REPO_INDEXES) {
      const found = repoIndexes.find((idx) => idx.name === indexName);
      expect(found, `Expected index ${indexName} on repositories`).toBeDefined();
      expect(found?.unique).toBe(0);
    }

    for (const legacyIndex of DROPPED_LEGACY_REPO_INDEXES) {
      expect(repoIndexes.map((idx) => idx.name)).not.toContain(legacyIndex);
    }

    for (const indexName of EXPECTED_RELEASE_INDEXES) {
      const found = releaseIndexes.find((idx) => idx.name === indexName);
      expect(found, `Expected index ${indexName} on releases`).toBeDefined();
      expect(found?.unique).toBe(0);
    }
  });

  it('upgrades a legacy v3 database (including case-only full_name duplicates) to v5 with all indexes and ANALYZE stats', async () => {
    const { runMigrations } = await import('../../src/db/migrations.js');

    const db = openMemoryDb();
    createLegacyV3Schema(db);

    // Insert two rows whose full_name differs only by letter case.
    // Migration must succeed because idx_repositories_full_name_nocase is non-unique.
    db.prepare(
      `
      INSERT INTO repositories (id, name, full_name, html_url, stargazers_count, owner_login)
      VALUES
        (10001, 'Repo', 'alice/Repo', 'https://github.com/alice/Repo', 42, 'alice'),
        (10002, 'repo', 'Alice/repo', 'https://github.com/Alice/repo', 99, 'Alice')
    `,
    ).run();

    seedSampleData(db, 50, 3);

    // Confirm no secondary indexes exist prior to migration
    const repoBefore = getIndexList(db, 'repositories').map((i) => i.name);
    const releaseBefore = getIndexList(db, 'releases').map((i) => i.name);
    for (const name of EXPECTED_REPO_INDEXES) {
      expect(repoBefore).not.toContain(name);
    }
    for (const name of EXPECTED_RELEASE_INDEXES) {
      expect(releaseBefore).not.toContain(name);
    }

    runMigrations(db);

    const versionRow = db.prepare('SELECT MAX(version) as version FROM schema_version').get() as {
      version: number;
    };
    expect(versionRow.version).toBe(7);

    const repoAfter = getIndexList(db, 'repositories');
    const releaseAfter = getIndexList(db, 'releases');
    for (const name of EXPECTED_REPO_INDEXES) {
      const found = repoAfter.find((i) => i.name === name);
      expect(found, `Missing index ${name} after v3->v5 migration`).toBeDefined();
      expect(found?.unique).toBe(0);
    }
    for (const name of EXPECTED_RELEASE_INDEXES) {
      const found = releaseAfter.find((i) => i.name === name);
      expect(found, `Missing index ${name} after v3->v5 migration`).toBeDefined();
      expect(found?.unique).toBe(0);
    }

    // Verify ANALYZE populated sqlite_stat1
    const statRows = db
      .prepare("SELECT tbl, idx FROM sqlite_stat1 WHERE tbl IN ('repositories', 'releases')")
      .all() as Array<{ tbl: string; idx: string | null }>;
    expect(statRows.length).toBeGreaterThan(0);

    // Both case-only duplicate rows remain intact
    const duplicateCount = db
      .prepare(
        "SELECT COUNT(*) as c FROM repositories WHERE full_name = 'alice/repo' COLLATE NOCASE",
      )
      .get() as { c: number };
    expect(duplicateCount.c).toBe(2);
  });

  it('upgrades an existing v4 database (with sync_revisions) to v5 and creates all five indexes', async () => {
    const { ensureSyncRevisionsSchema } = await import('../../src/db/schema.js');
    const { runMigrations } = await import('../../src/db/migrations.js');

    const db = openMemoryDb();
    createLegacyV3Schema(db);
    ensureSyncRevisionsSchema(db);
    db.prepare('INSERT INTO schema_version (version) VALUES (4)').run();

    seedSampleData(db, 20, 2);

    runMigrations(db);

    const versionRow = db.prepare('SELECT MAX(version) as version FROM schema_version').get() as {
      version: number;
    };
    expect(versionRow.version).toBe(7);

    const allIndexNames = [
      ...getIndexList(db, 'repositories').map((i) => i.name),
      ...getIndexList(db, 'releases').map((i) => i.name),
    ];
    for (const name of ALL_EXPECTED_INDEXES) {
      expect(allIndexNames).toContain(name);
    }
    for (const legacyIndex of DROPPED_LEGACY_REPO_INDEXES) {
      expect(allIndexNames).not.toContain(legacyIndex);
    }
  });

  it('upgrades a v5 database by dropping legacy stargazers_count index and trg_sync_rev_* triggers', async () => {
    const { runMigrations } = await import('../../src/db/migrations.js');

    const db = openMemoryDb();
    createLegacyV3Schema(db);
    seedSampleData(db, 20, 2);
    db.exec(`
      CREATE TABLE sync_revisions (slice TEXT PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 0);
      INSERT INTO sync_revisions (slice, revision) VALUES ('repos', 7);
      CREATE INDEX idx_repositories_stargazers_count ON repositories(stargazers_count DESC);
      CREATE TRIGGER trg_sync_rev_repositories_insert AFTER INSERT ON repositories BEGIN
        UPDATE sync_revisions SET revision = revision + 1 WHERE slice = 'repos';
      END;
      INSERT INTO schema_version (version) VALUES (4), (5);
    `);

    runMigrations(db);

    const versionRow = db.prepare('SELECT MAX(version) as version FROM schema_version').get() as {
      version: number;
    };
    expect(versionRow.version).toBe(7);

    const repoIndexNames = getIndexList(db, 'repositories').map((i) => i.name);
    expect(repoIndexNames).not.toContain('idx_repositories_stargazers_count');
    for (const name of EXPECTED_REPO_INDEXES) {
      expect(repoIndexNames).toContain(name);
    }

    const remainingTriggers = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_sync_rev_%'",
      )
      .all();
    expect(remainingTriggers).toHaveLength(0);

    // Existing revision counter is preserved across migration and raw INSERT fires 0 triggers
    db.prepare(
      "INSERT INTO repositories (id, name, full_name, html_url, stargazers_count, owner_login) VALUES (9999, 'post', 'o/post', 'https://github.com/o/post', 1, 'o')",
    ).run();
    const reposRev = db
      .prepare("SELECT revision FROM sync_revisions WHERE slice = 'repos'")
      .get() as { revision: number };
    expect(reposRev.revision).toBe(7);
  });

  it('uses index-backed query plans on all hot repository, release, and MCP queries', async () => {
    const { initializeSchema } = await import('../../src/db/schema.js');
    const { runMigrations } = await import('../../src/db/migrations.js');

    const db = openMemoryDb();
    initializeSchema(db);
    seedSampleData(db, 300, 5);
    runMigrations(db);
    db.exec('ANALYZE');

    // 1. GET /api/repositories & MCP default sort (stargazers_count DESC, full_name COLLATE NOCASE ASC)
    const reposPagePlan = getQueryPlanDetails(
      db,
      'SELECT * FROM repositories ORDER BY stargazers_count DESC, full_name COLLATE NOCASE ASC LIMIT ? OFFSET ?',
      [100, 0],
    );
    expect(reposPagePlan.join('\n')).toContain(
      'USING INDEX idx_repositories_stars_full_name_nocase',
    );
    expect(reposPagePlan.join('\n')).not.toContain('USE TEMP B-TREE');

    // 1b. MCP single-category filter with default sort
    const reposByCategoryPlan = getQueryPlanDetails(
      db,
      'SELECT * FROM repositories WHERE custom_category = ? ORDER BY stargazers_count DESC, full_name COLLATE NOCASE ASC LIMIT ? OFFSET ?',
      ['ai', 20, 0],
    );
    expect(reposByCategoryPlan.join('\n')).toContain(
      'SEARCH repositories USING INDEX idx_repositories_category_stars_full_name_nocase',
    );
    expect(reposByCategoryPlan.join('\n')).not.toContain('SCAN repositories');
    expect(reposByCategoryPlan.join('\n')).not.toContain('USE TEMP B-TREE');

    // 1c. MCP single-language filter with default sort
    const reposByLanguagePlan = getQueryPlanDetails(
      db,
      'SELECT * FROM repositories WHERE language IN (?) ORDER BY stargazers_count DESC, full_name COLLATE NOCASE ASC LIMIT ? OFFSET ?',
      ['TypeScript', 20, 0],
    );
    expect(reposByLanguagePlan.join('\n')).toContain(
      'SEARCH repositories USING INDEX idx_repositories_language_stars_full_name_nocase',
    );
    expect(reposByLanguagePlan.join('\n')).not.toContain('SCAN repositories');
    expect(reposByLanguagePlan.join('\n')).not.toContain('USE TEMP B-TREE');

    // 2. MCP loadAllRepositories
    const mcpLoadAllPlan = getQueryPlanDetails(
      db,
      'SELECT * FROM repositories ORDER BY stargazers_count DESC LIMIT ?',
      [50000],
    );
    expect(mcpLoadAllPlan.join('\n')).toContain(
      'USING INDEX idx_repositories_stars_full_name_nocase',
    );
    expect(mcpLoadAllPlan.join('\n')).not.toContain('USE TEMP B-TREE');

    // 3. MCP getRepository (COLLATE NOCASE lookup)
    const mcpGetRepoPlan = getQueryPlanDetails(
      db,
      'SELECT * FROM repositories WHERE full_name = ? COLLATE NOCASE',
      ['OWNER1/REPO-1'],
    );
    expect(mcpGetRepoPlan.join('\n')).toContain(
      'SEARCH repositories USING INDEX idx_repositories_full_name_nocase',
    );

    // 4. GET /api/releases (unfiltered)
    const releasesAllPlan = getQueryPlanDetails(
      db,
      'SELECT * FROM releases ORDER BY published_at DESC LIMIT ? OFFSET ?',
      [50, 0],
    );
    expect(releasesAllPlan.join('\n')).toContain('USING INDEX idx_releases_published_at');
    expect(releasesAllPlan.join('\n')).not.toContain('USE TEMP B-TREE FOR ORDER BY');

    // 5. GET /api/releases (filtered by repo_id)
    const releasesByRepoPlan = getQueryPlanDetails(
      db,
      'SELECT * FROM releases WHERE repo_id = ? ORDER BY published_at DESC LIMIT ? OFFSET ?',
      [1, 50, 0],
    );
    expect(releasesByRepoPlan.join('\n')).toContain(
      'SEARCH releases USING INDEX idx_releases_repo_id_published_at',
    );
    expect(releasesByRepoPlan.join('\n')).not.toContain('USE TEMP B-TREE FOR ORDER BY');

    // 6. GET /api/releases (filtered by unread=true / is_read = 0)
    const releasesUnreadPlan = getQueryPlanDetails(
      db,
      'SELECT * FROM releases WHERE is_read = 0 ORDER BY published_at DESC LIMIT ? OFFSET ?',
      [50, 0],
    );
    expect(releasesUnreadPlan.join('\n')).toContain(
      'SEARCH releases USING INDEX idx_releases_is_read_published_at',
    );
    expect(releasesUnreadPlan.join('\n')).not.toContain('USE TEMP B-TREE FOR ORDER BY');

    // 7. DELETE /api/repositories/:id -> DELETE FROM releases WHERE repo_id = ?
    const deleteReleasesPlan = getQueryPlanDetails(
      db,
      'DELETE FROM releases WHERE repo_id = ?',
      [1],
    );
    expect(deleteReleasesPlan.join('\n')).toContain('idx_releases_repo_id_published_at');
    expect(deleteReleasesPlan.join('\n')).not.toContain('SCAN releases');

    // 8. MCP getLatestRelease (NULLs sort last under DESC, so the composite index order holds)
    const mcpLatestReleasePlan = getQueryPlanDetails(
      db,
      `SELECT id, tag_name, name, html_url, published_at, prerelease, draft
       FROM releases
       WHERE repo_id = ?
       ORDER BY published_at DESC, id DESC
       LIMIT 1`,
      [1],
    );
    expect(mcpLatestReleasePlan.join('\n')).toContain(
      'SEARCH releases USING INDEX idx_releases_repo_id_published_at',
    );
    expect(mcpLatestReleasePlan.join('\n')).not.toContain('USE TEMP B-TREE FOR ORDER BY');

    // 9. MCP getRepositoryReleases
    const mcpRepoReleasesPlan = getQueryPlanDetails(
      db,
      `SELECT repo_id, tag_name, published_at, prerelease
       FROM releases
       WHERE repo_id = ?
       ORDER BY published_at DESC, id DESC
       LIMIT ?`,
      [1, 500],
    );
    expect(mcpRepoReleasesPlan.join('\n')).toContain(
      'SEARCH releases USING INDEX idx_releases_repo_id_published_at',
    );
    expect(mcpRepoReleasesPlan.join('\n')).not.toContain('USE TEMP B-TREE FOR ORDER BY');

    // 10. POST /api/releases/mark-all-read (filtered to unread or NULL rows via MULTI-INDEX OR)
    const markAllReadPlan = getQueryPlanDetails(
      db,
      'UPDATE releases SET is_read = 1 WHERE is_read = 0 OR is_read IS NULL',
    );
    const markAllReadPlanText = markAllReadPlan.join('\n');
    expect(markAllReadPlanText).toContain('MULTI-INDEX OR');
    expect(markAllReadPlanText).toContain('idx_releases_is_read_published_at');
    expect(markAllReadPlanText).not.toContain('SCAN releases');

    // Rows with NULL published_at must still come last (repo 20 has a NULL release).
    const orderedRows = db
      .prepare(
        'SELECT published_at FROM releases WHERE repo_id = ? ORDER BY published_at DESC, id DESC',
      )
      .all(20) as Array<{ published_at: string | null }>;
    expect(orderedRows.length).toBe(5);
    expect(orderedRows.at(-1)?.published_at).toBeNull();
    expect(orderedRows[0]?.published_at).not.toBeNull();
  });

  it('allows clean rollback via DROP INDEX IF EXISTS without losing table data', async () => {
    const { initializeSchema } = await import('../../src/db/schema.js');

    const db = openMemoryDb();
    initializeSchema(db);
    seedSampleData(db, 10, 2);

    for (const indexName of ALL_EXPECTED_INDEXES) {
      db.exec(`DROP INDEX IF EXISTS ${indexName}`);
    }

    const repoCount = (db.prepare('SELECT COUNT(*) as c FROM repositories').get() as { c: number })
      .c;
    const releaseCount = (db.prepare('SELECT COUNT(*) as c FROM releases').get() as { c: number })
      .c;
    expect(repoCount).toBe(10);
    expect(releaseCount).toBe(20);
  });
});

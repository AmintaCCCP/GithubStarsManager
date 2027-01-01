import type Database from 'better-sqlite3';

export function addColumnIfMissing(
  db: Database.Database,
  table: string,
  column: string,
  definition: string,
): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!columns.some((col) => col.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

export function initializeSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_version (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS repositories (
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
      last_edited TEXT,
      subscribed_to_releases INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS releases (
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

    CREATE TABLE IF NOT EXISTS categories (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      icon TEXT NOT NULL DEFAULT '📁',
      keywords TEXT,
      color TEXT,
      sort_order INTEGER DEFAULT 0,
      is_custom INTEGER DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS ai_configs (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      api_type TEXT DEFAULT 'openai',
      base_url TEXT NOT NULL,
      api_key_encrypted TEXT NOT NULL,
      model TEXT NOT NULL,
      is_active INTEGER DEFAULT 0,
      custom_prompt TEXT,
      use_custom_prompt INTEGER DEFAULT 0,
      concurrency INTEGER DEFAULT 1,
      reasoning_effort TEXT,
      mimo_plan TEXT
    );

    CREATE TABLE IF NOT EXISTS webdav_configs (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      username TEXT NOT NULL,
      password_encrypted TEXT NOT NULL,
      path TEXT NOT NULL DEFAULT '/',
      is_active INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS asset_filters (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      keywords TEXT,
      platform TEXT,
      sort_order INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT
    );

    CREATE TABLE IF NOT EXISTS embedding_configs (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      api_type TEXT NOT NULL DEFAULT 'openai',
      base_url TEXT NOT NULL DEFAULT '',
      api_key_encrypted TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      dimensions INTEGER NOT NULL DEFAULT 1536,
      is_active INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS vector_search_configs (
      id TEXT PRIMARY KEY DEFAULT 'default',
      enabled INTEGER NOT NULL DEFAULT 0,
      worker_url TEXT NOT NULL DEFAULT '',
      auth_token_encrypted TEXT NOT NULL DEFAULT '',
      embedding_config_id TEXT,
      index_mode TEXT NOT NULL DEFAULT 'readme',
      readme_max_chars INTEGER NOT NULL DEFAULT 6000,
      search_threshold REAL DEFAULT 0.35,
      search_top_k INTEGER DEFAULT 30,
      enable_hyde INTEGER DEFAULT 1,
      enable_reranking INTEGER DEFAULT 1,
      embedding_format_version INTEGER,
      storage_backend TEXT,
      embedding_provider TEXT,
      builtin_model_id TEXT,
      model_download_mirror TEXT,
      rerank_enabled INTEGER,
      rerank_model_id TEXT,
      batch_size INTEGER,
      embed_concurrency INTEGER,
      status_json TEXT,
      last_sync_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  addColumnIfMissing(db, 'ai_configs', 'reasoning_effort', 'TEXT');
  addColumnIfMissing(db, 'ai_configs', 'mimo_plan', 'TEXT');
  addColumnIfMissing(db, 'repositories', 'category_locked', 'INTEGER DEFAULT 0');
  addColumnIfMissing(db, 'repositories', 'description_display', 'TEXT');
  addColumnIfMissing(db, 'repositories', 'tags_display', 'TEXT');
  addColumnIfMissing(db, 'releases', 'zipball_url', 'TEXT');
  addColumnIfMissing(db, 'releases', 'tarball_url', 'TEXT');
  addColumnIfMissing(db, 'categories', 'description', 'TEXT');
  addColumnIfMissing(db, 'categories', 'color', 'TEXT');
  addColumnIfMissing(db, 'categories', 'sort_order', 'INTEGER DEFAULT 0');
  addColumnIfMissing(db, 'asset_filters', 'description', 'TEXT');
  addColumnIfMissing(db, 'asset_filters', 'platform', 'TEXT');
  addColumnIfMissing(db, 'asset_filters', 'sort_order', 'INTEGER DEFAULT 0');
  addColumnIfMissing(db, 'vector_search_configs', 'index_mode', "TEXT NOT NULL DEFAULT 'readme'");
  addColumnIfMissing(
    db,
    'vector_search_configs',
    'readme_max_chars',
    'INTEGER NOT NULL DEFAULT 6000',
  );
  addColumnIfMissing(db, 'vector_search_configs', 'search_threshold', 'REAL DEFAULT 0.35');
  addColumnIfMissing(db, 'vector_search_configs', 'search_top_k', 'INTEGER DEFAULT 30');
  addColumnIfMissing(db, 'vector_search_configs', 'enable_hyde', 'INTEGER DEFAULT 1');
  addColumnIfMissing(db, 'vector_search_configs', 'enable_reranking', 'INTEGER DEFAULT 1');
  addColumnIfMissing(db, 'vector_search_configs', 'embedding_format_version', 'INTEGER');
  addColumnIfMissing(db, 'vector_search_configs', 'storage_backend', 'TEXT');
  addColumnIfMissing(db, 'vector_search_configs', 'embedding_provider', 'TEXT');
  addColumnIfMissing(db, 'vector_search_configs', 'builtin_model_id', 'TEXT');
  addColumnIfMissing(db, 'vector_search_configs', 'model_download_mirror', 'TEXT');
  addColumnIfMissing(db, 'vector_search_configs', 'rerank_enabled', 'INTEGER');
  addColumnIfMissing(db, 'vector_search_configs', 'rerank_model_id', 'TEXT');
  addColumnIfMissing(db, 'vector_search_configs', 'batch_size', 'INTEGER');
  addColumnIfMissing(db, 'vector_search_configs', 'embed_concurrency', 'INTEGER');
  addColumnIfMissing(db, 'repositories', 'vector_indexed_at', 'TEXT');
  addColumnIfMissing(db, 'repositories', 'license', 'TEXT');
  addColumnIfMissing(db, 'webdav_configs', 'custom_user_agent', 'TEXT');
  // 上一次向量索引时采用的 license 值（SPDX id / null）。用于增量谓词判断 license 是否
  // 变化：当期 license 与此值不一致时需重新索引，保证 license 变更能使向量元数据失效。
  addColumnIfMissing(db, 'repositories', 'vector_indexed_license', 'TEXT');
  addColumnIfMissing(db, 'repositories', 'custom_alias', 'TEXT');
  addColumnIfMissing(db, 'repositories', 'custom_notes', 'TEXT');
  addColumnIfMissing(db, 'repositories', 'adoption_status', 'TEXT');
  addColumnIfMissing(db, 'repositories', 'adoption_updated_at', 'TEXT');
  addColumnIfMissing(db, 'repositories', 'starred_version', 'TEXT');
  addColumnIfMissing(db, 'repositories', 'adoption_note_version', 'TEXT');

  ensureSyncRevisionsSchema(db);
  ensureSecondaryIndexes(db);
}

export function ensureSecondaryIndexes(db: Database.Database): void {
  db.exec(`
    DROP INDEX IF EXISTS idx_repositories_stargazers_count;

    CREATE INDEX IF NOT EXISTS idx_repositories_stars_full_name_nocase
      ON repositories(stargazers_count DESC, full_name COLLATE NOCASE ASC);

    CREATE INDEX IF NOT EXISTS idx_repositories_category_stars_full_name_nocase
      ON repositories(custom_category, stargazers_count DESC, full_name COLLATE NOCASE ASC);

    CREATE INDEX IF NOT EXISTS idx_repositories_language_stars_full_name_nocase
      ON repositories(language, stargazers_count DESC, full_name COLLATE NOCASE ASC);

    CREATE INDEX IF NOT EXISTS idx_repositories_full_name_nocase
      ON repositories(full_name COLLATE NOCASE);

    CREATE INDEX IF NOT EXISTS idx_releases_published_at
      ON releases(published_at DESC);

    CREATE INDEX IF NOT EXISTS idx_releases_repo_id_published_at
      ON releases(repo_id, published_at DESC, id DESC);

    CREATE INDEX IF NOT EXISTS idx_releases_is_read_published_at
      ON releases(is_read, published_at DESC);
  `);
}

const SYNC_REVISION_TABLE_MAPPINGS: ReadonlyArray<{ slice: string; table: string }> = [
  { slice: 'repos', table: 'repositories' },
  { slice: 'releases', table: 'releases' },
  { slice: 'ai', table: 'ai_configs' },
  { slice: 'webdav', table: 'webdav_configs' },
  { slice: 'embedding', table: 'embedding_configs' },
  { slice: 'vectorSearch', table: 'vector_search_configs' },
  { slice: 'settings', table: 'settings' },
];

export function ensureSyncRevisionsSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sync_revisions (
      slice TEXT PRIMARY KEY,
      revision INTEGER NOT NULL DEFAULT 0
    );
  `);

  const seedStmt = db.prepare(
    'INSERT OR IGNORE INTO sync_revisions (slice, revision) VALUES (?, 0)',
  );
  for (const { slice, table } of SYNC_REVISION_TABLE_MAPPINGS) {
    seedStmt.run(slice);
    for (const op of ['insert', 'update', 'delete'] as const) {
      db.exec(`DROP TRIGGER IF EXISTS trg_sync_rev_${table}_${op};`);
    }
  }
}

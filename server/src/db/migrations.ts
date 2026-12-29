import type Database from 'better-sqlite3';
import {
  initializeSchema,
  addColumnIfMissing,
  ensureSyncRevisionsSchema,
  ensureSecondaryIndexes,
} from './schema.js';
import { logger } from '../services/logger.js';

const migrations: Record<number, (db: Database.Database) => void> = {
  1: (db) => {
    initializeSchema(db);
  },
  2: (db) => {
    addColumnIfMissing(db, 'webdav_configs', 'custom_user_agent', 'TEXT');
  },
  3: (db) => {
    addColumnIfMissing(db, 'repositories', 'description_display', 'TEXT');
    addColumnIfMissing(db, 'repositories', 'tags_display', 'TEXT');
  },
  4: (db) => {
    ensureSyncRevisionsSchema(db);
  },
  5: (db) => {
    ensureSecondaryIndexes(db);
    db.exec('ANALYZE');
  },
  6: (db) => {
    ensureSyncRevisionsSchema(db);
    ensureSecondaryIndexes(db);
    db.exec('ANALYZE');
  },
  7: (db) => {
    addColumnIfMissing(db, 'repositories', 'custom_alias', 'TEXT');
    addColumnIfMissing(db, 'repositories', 'custom_notes', 'TEXT');
  },
  8: (db) => {
    addColumnIfMissing(db, 'repositories', 'adoption_status', 'TEXT');
    addColumnIfMissing(db, 'repositories', 'adoption_updated_at', 'TEXT');
    addColumnIfMissing(db, 'repositories', 'starred_version', 'TEXT');
    addColumnIfMissing(db, 'repositories', 'adoption_note_version', 'TEXT');
  },
};

const TARGET_SCHEMA_VERSION = Math.max(...Object.keys(migrations).map(Number));

export function runMigrations(db: Database.Database): void {
  // Fast-path: SQLite stores user_version in the DB file header (zero DDL / table queries).
  const userVersion = db.pragma('user_version', { simple: true }) as number;
  if (typeof userVersion === 'number' && userVersion >= TARGET_SCHEMA_VERSION) {
    return;
  }

  // Ensure schema_version table exists first
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_version (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const currentVersionRow = db
    .prepare('SELECT MAX(version) as version FROM schema_version')
    .get() as { version: number | null } | undefined;

  const currentVersion = currentVersionRow?.version ?? 0;

  if (currentVersion >= TARGET_SCHEMA_VERSION) {
    // Backfill user_version on legacy DBs so subsequent opens hit the zero-DDL fast-path.
    db.pragma(`user_version = ${TARGET_SCHEMA_VERSION}`);
    return;
  }

  const applyMigration = db.transaction(() => {
    // Legacy DBs may have skipped versions whose tables/columns were only added via
    // initializeSchema (never given a dedicated migration); it is idempotent.
    if (currentVersion >= 1) {
      initializeSchema(db);
    }
    for (let v = currentVersion + 1; v <= TARGET_SCHEMA_VERSION; v++) {
      const migration = migrations[v];
      if (migration) {
        logger.info('db.migration', `Applying migration v${v}...`);
        migration(db);
        db.prepare('INSERT OR REPLACE INTO schema_version (version) VALUES (?)').run(v);
        logger.info('db.migration', `Migration v${v} applied.`);
      }
    }
    db.pragma(`user_version = ${TARGET_SCHEMA_VERSION}`);
  });

  applyMigration();
}

'use strict';

const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLocalVectorStoreManager } = require('./localVectorStore');

describe('electron/localVectorStore', () => {
  const tempDirs = [];
  const managers = [];

  function makeManager() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-local-vector-'));
    tempDirs.push(dir);
    const manager = createLocalVectorStoreManager({ baseDir: dir });
    managers.push(manager);
    return { dir, manager };
  }

  function makeVector(id, values) {
    return {
      id,
      values,
      metadata: {
        full_name: `org/${id}`,
        description: '',
        language: 'TypeScript',
        stars: 1,
        tags: [],
      },
    };
  }

  afterEach(() => {
    while (managers.length > 0) {
      managers.pop().closeAll();
    }
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
    }
  });

  it('persists Float32Array vectors per profile, queries by cosine similarity, and isolates profiles', () => {
    const { manager } = makeManager();

    const up = manager.upsert(
      'profile-a',
      [
        {
          id: '101',
          values: [1, 0, 0, 0],
          metadata: {
            full_name: 'org/repo-alpha',
            description: 'Alpha tool',
            language: 'TypeScript',
            stars: 1200,
            tags: ['cli'],
          },
        },
        {
          id: '102',
          values: [0, 1, 0, 0],
          metadata: {
            full_name: 'org/repo-beta',
            description: 'Beta lib',
            language: 'Rust',
            stars: 500,
            tags: ['wasm'],
          },
        },
      ],
      'bge-small-zh-v1.5',
    );
    assert.equal(up.upserted, 2);

    manager.upsert(
      'profile-b',
      [
        {
          id: '201',
          values: [1, 0, 0, 0],
          metadata: {
            full_name: 'other/repo',
            description: 'Other',
            language: 'Go',
            stars: 10,
            tags: [],
          },
        },
      ],
      'bge-small-zh-v1.5',
    );

    const resA = manager.query('profile-a', [0.95, 0.05, 0, 0], { topK: 5, threshold: 0.5 });
    assert.equal(resA.matches.length, 1);
    assert.equal(resA.matches[0].id, '101');
    assert.equal(resA.matches[0].metadata.full_name, 'org/repo-alpha');
    assert.ok(resA.matches[0].score > 0.99);

    const statusA = manager.getStatus('profile-a');
    assert.equal(statusA.vectorCount, 2);
    assert.equal(statusA.dimensions, 4);
    assert.equal(statusA.modelId, 'bge-small-zh-v1.5');
    assert.equal(statusA.engine, 'sqlite');
    assert.ok(statusA.storageBytes > 0);

    const statusB = manager.getStatus('profile-b');
    assert.equal(statusB.vectorCount, 1);
  });

  it('supports delete, cleanup, and clear while keeping matrix cache consistent', () => {
    const { manager } = makeManager();

    manager.upsert('p1', [
      {
        id: '1',
        values: [1, 0],
        metadata: { full_name: 'a/1', description: '', language: '', stars: 1, tags: [] },
      },
      {
        id: '2',
        values: [0.9, 0.1],
        metadata: { full_name: 'a/2', description: '', language: '', stars: 2, tags: [] },
      },
      {
        id: '3',
        values: [0, 1],
        metadata: { full_name: 'a/3', description: '', language: '', stars: 3, tags: [] },
      },
    ]);

    assert.equal(manager.delete('p1', ['2']).deleted, 1);
    assert.equal(manager.getStatus('p1').vectorCount, 2);

    assert.equal(manager.cleanup('p1', ['1']).deleted, 1);
    assert.equal(manager.getStatus('p1').vectorCount, 1);

    const matches = manager.query('p1', [1, 0], { topK: 5, threshold: 0.1 }).matches;
    assert.deepEqual(
      matches.map((m) => m.id),
      ['1'],
    );

    assert.equal(manager.clear('p1').deleted, 1);
    assert.equal(manager.getStatus('p1').vectorCount, 0);
    assert.deepEqual(manager.query('p1', [1, 0], { topK: 5, threshold: 0.1 }).matches, []);
  });

  it('isolates models within the same profile for query, status, delete, cleanup, and clear', () => {
    const { manager } = makeManager();

    manager.upsert(
      'shared',
      [makeVector('a1', [1, 0, 0]), makeVector('a2', [0, 1, 0]), makeVector('a3', [0, 0, 1])],
      'model-a',
    );
    manager.upsert('shared', [makeVector('b1', [1, 0, 0]), makeVector('b2', [0, 1, 0])], 'model-b');

    const queryA = manager
      .query('shared', [1, 0, 0], { topK: 10, threshold: 0, modelId: 'model-a' })
      .matches.map((m) => m.id)
      .sort();
    assert.deepEqual(queryA, ['a1', 'a2', 'a3']);

    const queryB = manager
      .query('shared', [1, 0, 0], { topK: 10, threshold: 0, modelId: 'model-b' })
      .matches.map((m) => m.id)
      .sort();
    assert.deepEqual(queryB, ['b1', 'b2']);

    const queryAAgain = manager
      .query('shared', [1, 0, 0], { topK: 10, threshold: 0, modelId: 'model-a' })
      .matches.map((m) => m.id)
      .sort();
    assert.deepEqual(queryAAgain, ['a1', 'a2', 'a3']);

    assert.equal(manager.getStatus('shared').vectorCount, 5);
    assert.equal(manager.getStatus('shared', 'model-a').vectorCount, 3);
    assert.equal(manager.getStatus('shared', 'model-a').modelId, 'model-a');
    assert.equal(manager.getStatus('shared', 'model-b').vectorCount, 2);
    assert.equal(manager.getStatus('shared', 'model-b').modelId, 'model-b');

    assert.equal(manager.delete('shared', ['a1'], 'model-b').deleted, 0);
    assert.equal(manager.getStatus('shared', 'model-a').vectorCount, 3);
    assert.equal(manager.delete('shared', ['a1'], 'model-a').deleted, 1);

    assert.equal(manager.cleanup('shared', ['a2'], 'model-a').deleted, 1);
    assert.equal(manager.getStatus('shared', 'model-a').vectorCount, 1);
    assert.equal(manager.getStatus('shared', 'model-b').vectorCount, 2);

    assert.equal(manager.clear('shared', 'model-a').deleted, 1);
    assert.equal(manager.getStatus('shared', 'model-a').vectorCount, 0);
    assert.equal(manager.getStatus('shared', 'model-b').vectorCount, 2);
    assert.equal(manager.clear('shared').deleted, 2);
    assert.equal(manager.getStatus('shared').vectorCount, 0);
  });

  it('keeps legacy rows with empty model_id readable for the active model', () => {
    const { manager } = makeManager();

    manager.upsert('legacy', [makeVector('legacy-1', [1, 0])]);
    manager.upsert('legacy', [makeVector('model-1', [0, 1])], 'model-a');

    assert.equal(manager.getStatus('legacy').vectorCount, 2);
    assert.equal(manager.getStatus('legacy', 'model-a').vectorCount, 2);
    assert.equal(
      manager.query('legacy', [1, 0], { topK: 5, threshold: 0, modelId: 'model-a' }).matches.length,
      2,
    );
    assert.equal(manager.query('legacy', [1, 0], { topK: 5, threshold: 0 }).matches.length, 2);

    assert.equal(manager.cleanup('legacy', [], 'model-a').deleted, 2);
    assert.equal(manager.getStatus('legacy').vectorCount, 0);
  });

  it('dropProfile closes handles, deletes sqlite/-wal/-shm, and invalidates cached matrices', () => {
    const { manager } = makeManager();

    manager.upsert('drop-me', [makeVector('v1', [1, 0])], 'model-a');
    manager.upsert('drop-me', [makeVector('v2', [0, 1])], 'model-b');
    manager.upsert('keep-me', [makeVector('k1', [1, 0])], 'model-a');

    const dbPath = manager.getDbPath('drop-me');
    assert.equal(fs.existsSync(dbPath), true);
    assert.equal(fs.existsSync(`${dbPath}-wal`), true);
    assert.equal(fs.existsSync(`${dbPath}-shm`), true);

    assert.equal(
      manager.query('drop-me', [1, 0], { topK: 5, threshold: 0, modelId: 'model-a' }).matches
        .length,
      1,
    );
    assert.equal(
      manager.query('drop-me', [1, 0], { topK: 5, threshold: 0, modelId: 'model-b' }).matches
        .length,
      1,
    );

    const result = manager.dropProfile('drop-me');
    assert.equal(result.dropped, true);
    assert.equal(fs.existsSync(dbPath), false);
    assert.equal(fs.existsSync(`${dbPath}-wal`), false);
    assert.equal(fs.existsSync(`${dbPath}-shm`), false);

    assert.deepEqual(
      manager.query('drop-me', [1, 0], { topK: 5, threshold: 0, modelId: 'model-a' }).matches,
      [],
    );
    assert.equal(manager.getStatus('drop-me').vectorCount, 0);
    assert.equal(manager.getStatus('keep-me', 'model-a').vectorCount, 1);
  });

  it('stores same repo_id under multiple models independently, reuses a single DB handle, and reports modelBreakdown', () => {
    const { manager } = makeManager();

    manager.upsert(
      'multi-model',
      [makeVector('repo-1', [1, 0, 0, 0]), makeVector('repo-2', [0, 1, 0, 0])],
      'builtin:bge-small-zh-v1.5',
    );
    manager.upsert(
      'multi-model',
      [makeVector('repo-1', [0, 1, 0]), makeVector('repo-2', [1, 0, 0])],
      'builtin:bge-small-en-v1.5',
    );

    // Switching back to model A keeps full count, dimensions, and query recall
    const statusA = manager.getStatus('multi-model', 'builtin:bge-small-zh-v1.5');
    assert.equal(statusA.vectorCount, 2);
    assert.equal(statusA.totalVectorCount, 4);
    assert.equal(statusA.dimensions, 4);
    assert.equal(statusA.modelId, 'builtin:bge-small-zh-v1.5');
    assert.equal(statusA.modelBreakdown.length, 2);

    const statusB = manager.getStatus('multi-model', 'builtin:bge-small-en-v1.5');
    assert.equal(statusB.vectorCount, 2);
    assert.equal(statusB.totalVectorCount, 4);
    assert.equal(statusB.dimensions, 3);

    const statusEmpty = manager.getStatus('multi-model', 'builtin:unindexed-model');
    assert.equal(statusEmpty.vectorCount, 0);
    assert.equal(statusEmpty.totalVectorCount, 4);
    assert.equal(statusEmpty.modelId, 'builtin:unindexed-model');

    const matchesA = manager.query('multi-model', [1, 0, 0, 0], {
      topK: 5,
      threshold: 0.9,
      modelId: 'builtin:bge-small-zh-v1.5',
    }).matches;
    assert.deepEqual(
      matchesA.map((m) => m.id),
      ['repo-1'],
    );

    const matchesB = manager.query('multi-model', [1, 0, 0], {
      topK: 5,
      threshold: 0.9,
      modelId: 'builtin:bge-small-en-v1.5',
    }).matches;
    assert.deepEqual(
      matchesB.map((m) => m.id),
      ['repo-2'],
    );

    // Single DatabaseSync handle per profile regardless of how many models were queried
    assert.equal(manager.getOpenHandleCount(), 1);

    // Clearing model A preserves model B
    assert.equal(manager.clear('multi-model', 'builtin:bge-small-zh-v1.5').deleted, 2);
    assert.equal(manager.getStatus('multi-model', 'builtin:bge-small-zh-v1.5').vectorCount, 0);
    assert.equal(manager.getStatus('multi-model', 'builtin:bge-small-en-v1.5').vectorCount, 2);
    assert.equal(manager.getStatus('multi-model', 'builtin:bge-small-en-v1.5').totalVectorCount, 2);
  });

  it('migrates a legacy v1 single-PK SQLite table to composite PK (repo_id, model_id) without data loss', () => {
    const { DatabaseSync } = require('node:sqlite');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-local-vector-v1-'));
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'legacy-profile.sqlite');

    const legacyDb = new DatabaseSync(dbPath);
    legacyDb.exec(`
      CREATE TABLE vectors (
        repo_id TEXT PRIMARY KEY,
        vector BLOB NOT NULL,
        dimensions INTEGER NOT NULL,
        model_id TEXT NOT NULL DEFAULT '',
        metadata_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    const blob = Buffer.from(new Float32Array([1, 0, 0]).buffer);
    legacyDb
      .prepare(
        'INSERT INTO vectors (repo_id, vector, dimensions, model_id, metadata_json, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        'repo-legacy',
        blob,
        3,
        'model-a',
        JSON.stringify({
          full_name: 'org/legacy',
          description: '',
          language: '',
          stars: 1,
          tags: [],
        }),
        '2025-01-01T00:00:00.000Z',
      );
    legacyDb.close();

    const manager = createLocalVectorStoreManager({ baseDir: dir });
    managers.push(manager);

    // Existing row is preserved
    assert.equal(manager.getStatus('legacy-profile', 'model-a').vectorCount, 1);

    // Upserting the same repo_id under model-b does NOT overwrite model-a
    manager.upsert('legacy-profile', [makeVector('repo-legacy', [0, 1, 0, 0])], 'model-b');
    assert.equal(manager.getStatus('legacy-profile', 'model-a').vectorCount, 1);
    assert.equal(manager.getStatus('legacy-profile', 'model-b').vectorCount, 1);
    assert.equal(manager.getStatus('legacy-profile', 'model-a').totalVectorCount, 2);

    // Reopening an already-migrated database is a safe no-op
    manager.closeAll();
    const reopened = createLocalVectorStoreManager({ baseDir: dir });
    managers.push(reopened);
    assert.equal(reopened.getStatus('legacy-profile', 'model-a').vectorCount, 1);
    assert.equal(reopened.getStatus('legacy-profile', 'model-b').vectorCount, 1);
  });

  it('rolls back a failed v1 migration, preserves legacy rows, and closes the failed handle', () => {
    const { DatabaseSync } = require('node:sqlite');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-local-vector-migrate-fail-'));
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'legacy-conflict.sqlite');

    const legacyDb = new DatabaseSync(dbPath);
    legacyDb.exec(`
      CREATE TABLE vectors (
        repo_id TEXT PRIMARY KEY,
        vector BLOB NOT NULL,
        dimensions INTEGER NOT NULL,
        model_id TEXT NOT NULL DEFAULT '',
        metadata_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE vectors_v2 (sentinel TEXT);
    `);
    const blob = Buffer.from(new Float32Array([1, 0, 0]).buffer);
    legacyDb
      .prepare(
        'INSERT INTO vectors (repo_id, vector, dimensions, model_id, metadata_json, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        'repo-legacy',
        blob,
        3,
        'model-a',
        JSON.stringify({
          full_name: 'org/legacy',
          description: '',
          language: '',
          stars: 1,
          tags: [],
        }),
        '2025-01-01T00:00:00.000Z',
      );
    legacyDb.close();

    const manager = createLocalVectorStoreManager({ baseDir: dir });
    managers.push(manager);

    assert.throws(() => manager.getStatus('legacy-conflict', 'model-a'), /vectors_v2/);
    assert.equal(manager.getOpenHandleCount(), 0);

    const verifyDb = new DatabaseSync(dbPath);
    const columns = verifyDb.prepare('PRAGMA table_info(vectors)').all();
    const rows = verifyDb.prepare('SELECT repo_id FROM vectors').all();
    verifyDb.exec('DROP TABLE vectors_v2');
    verifyDb.close();
    assert.equal(columns.find((col) => col.name === 'repo_id').pk, 1);
    assert.equal(columns.find((col) => col.name === 'model_id').pk, 0);
    assert.deepEqual(
      rows.map((row) => row.repo_id),
      ['repo-legacy'],
    );

    // Retrying after the conflict is removed completes the migration without loss
    assert.equal(manager.getStatus('legacy-conflict', 'model-a').vectorCount, 1);
    assert.equal(manager.getStatus('legacy-conflict', 'model-a').totalVectorCount, 1);
  });
});

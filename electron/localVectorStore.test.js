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
});

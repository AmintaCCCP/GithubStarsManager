'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function sanitizeProfileId(profileId) {
  const raw = typeof profileId === 'string' && profileId.trim() ? profileId.trim() : 'default';
  return raw.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 128) || 'default';
}

function normalizeVectorInto(values, target, offset, dimensions) {
  let normSq = 0;
  for (let i = 0; i < dimensions; i += 1) {
    const v = Number(values[i]) || 0;
    normSq += v * v;
  }
  const invNorm = normSq > 0 ? 1 / Math.sqrt(normSq) : 0;
  for (let i = 0; i < dimensions; i += 1) {
    target[offset + i] = (Number(values[i]) || 0) * invNorm;
  }
}

function float32ToBuffer(values) {
  const arr = values instanceof Float32Array ? values : Float32Array.from(values);
  return Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
}

function bufferToFloat32(buf) {
  const view = buf instanceof Uint8Array ? buf : Buffer.isBuffer(buf) ? buf : new Uint8Array(buf);
  const copy = new Uint8Array(view.byteLength);
  copy.set(view);
  return new Float32Array(copy.buffer);
}

function createLocalVectorStoreManager(options) {
  const baseDir = path.resolve(options.baseDir);
  const dbHandles = new Map();
  const matrixCaches = new Map();

  function getDbPath(profileId) {
    const safeId = sanitizeProfileId(profileId);
    return path.join(baseDir, `${safeId}.sqlite`);
  }

  function getDb(profileId) {
    const safeId = sanitizeProfileId(profileId);
    let entry = dbHandles.get(safeId);
    if (entry) return entry;

    fs.mkdirSync(baseDir, { recursive: true });
    const dbPath = getDbPath(safeId);
    const db = new DatabaseSync(dbPath);
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS vectors (
        repo_id TEXT PRIMARY KEY,
        vector BLOB NOT NULL,
        dimensions INTEGER NOT NULL,
        model_id TEXT NOT NULL DEFAULT '',
        metadata_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    entry = { db, dbPath, safeId };
    dbHandles.set(safeId, entry);
    return entry;
  }

  function invalidateCache(profileId) {
    const safeId = sanitizeProfileId(profileId);
    matrixCaches.delete(safeId);
  }

  function loadMatrixCache(profileId) {
    const safeId = sanitizeProfileId(profileId);
    const existing = matrixCaches.get(safeId);
    if (existing) return existing;

    const { db } = getDb(safeId);
    const rows = db
      .prepare('SELECT repo_id, vector, dimensions, model_id, metadata_json FROM vectors')
      .all();

    if (rows.length === 0) {
      const empty = {
        count: 0,
        dimensions: 0,
        modelId: '',
        ids: [],
        metadata: [],
        matrix: new Float32Array(0),
      };
      matrixCaches.set(safeId, empty);
      return empty;
    }

    const targetDims = Number(rows[0].dimensions) || 0;
    const validRows = rows.filter((row) => Number(row.dimensions) === targetDims && targetDims > 0);
    const count = validRows.length;
    const matrix = new Float32Array(count * targetDims);
    const ids = new Array(count);
    const metadata = new Array(count);
    let modelId = '';

    for (let i = 0; i < count; i += 1) {
      const row = validRows[i];
      ids[i] = String(row.repo_id);
      if (!modelId && typeof row.model_id === 'string' && row.model_id) {
        modelId = row.model_id;
      }
      try {
        metadata[i] = JSON.parse(String(row.metadata_json || '{}'));
      } catch {
        metadata[i] = {
          full_name: '',
          description: '',
          language: '',
          stars: 0,
          tags: [],
        };
      }
      const vec = bufferToFloat32(row.vector);
      if (vec.length === targetDims) {
        normalizeVectorInto(vec, matrix, i * targetDims, targetDims);
      }
    }

    const cache = {
      count,
      dimensions: targetDims,
      modelId,
      ids,
      metadata,
      matrix,
    };
    matrixCaches.set(safeId, cache);
    return cache;
  }

  function upsert(profileId, vectors, modelId = '') {
    if (!Array.isArray(vectors) || vectors.length === 0) {
      return { upserted: 0 };
    }
    const { db } = getDb(profileId);
    const stmt = db.prepare(`
      INSERT INTO vectors (repo_id, vector, dimensions, model_id, metadata_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(repo_id) DO UPDATE SET
        vector = excluded.vector,
        dimensions = excluded.dimensions,
        model_id = excluded.model_id,
        metadata_json = excluded.metadata_json,
        updated_at = excluded.updated_at
    `);
    const now = new Date().toISOString();
    let upserted = 0;
    db.exec('BEGIN');
    try {
      for (const item of vectors) {
        if (
          !item ||
          typeof item.id !== 'string' ||
          !Array.isArray(item.values) ||
          item.values.length === 0
        ) {
          continue;
        }
        const blob = float32ToBuffer(item.values);
        const metadataJson = JSON.stringify(item.metadata || {});
        stmt.run(
          item.id,
          blob,
          item.values.length,
          typeof modelId === 'string' ? modelId : '',
          metadataJson,
          now,
        );
        upserted += 1;
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    invalidateCache(profileId);
    return { upserted };
  }

  function query(profileId, vector, opts = {}) {
    if (!Array.isArray(vector) || vector.length === 0) {
      return { matches: [] };
    }
    const topK = Number.isInteger(opts.topK) && opts.topK > 0 ? opts.topK : 20;
    const threshold =
      typeof opts.threshold === 'number' && Number.isFinite(opts.threshold) ? opts.threshold : 0.35;

    const cache = loadMatrixCache(profileId);
    if (cache.count === 0 || cache.dimensions !== vector.length) {
      return { matches: [] };
    }

    const dims = cache.dimensions;
    const queryUnit = new Float32Array(dims);
    normalizeVectorInto(vector, queryUnit, 0, dims);

    const { matrix, count, ids, metadata } = cache;
    const scored = [];
    for (let i = 0; i < count; i += 1) {
      const offset = i * dims;
      let dot = 0;
      for (let d = 0; d < dims; d += 1) {
        dot += matrix[offset + d] * queryUnit[d];
      }
      if (dot >= threshold) {
        scored.push({ index: i, score: dot });
      }
    }

    scored.sort((a, b) => b.score - a.score);
    const matches = scored.slice(0, topK).map((entry) => ({
      id: ids[entry.index],
      score: entry.score,
      metadata: metadata[entry.index],
    }));

    return { matches };
  }

  function remove(profileId, ids) {
    if (!Array.isArray(ids) || ids.length === 0) {
      return { deleted: 0 };
    }
    const { db } = getDb(profileId);
    const stmt = db.prepare('DELETE FROM vectors WHERE repo_id = ?');
    let deleted = 0;
    db.exec('BEGIN');
    try {
      for (const id of ids) {
        if (typeof id !== 'string' || !id) continue;
        const result = stmt.run(id);
        deleted += Number(result?.changes || 0);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    invalidateCache(profileId);
    return { deleted };
  }

  function cleanup(profileId, keepIds) {
    const keepSet = new Set(Array.isArray(keepIds) ? keepIds.map(String) : []);
    const { db } = getDb(profileId);
    const existing = db.prepare('SELECT repo_id FROM vectors').all();
    const toDelete = [];
    for (const row of existing) {
      const id = String(row.repo_id);
      if (!keepSet.has(id)) {
        toDelete.push(id);
      }
    }
    if (toDelete.length === 0) {
      return { deleted: 0 };
    }
    return remove(profileId, toDelete);
  }

  function clear(profileId) {
    const { db } = getDb(profileId);
    const result = db.prepare('DELETE FROM vectors').run();
    try {
      db.exec('VACUUM');
    } catch {
      // Ignore VACUUM errors if WAL is busy
    }
    invalidateCache(profileId);
    return { deleted: Number(result?.changes || 0) };
  }

  function getStatus(profileId) {
    const { db, dbPath } = getDb(profileId);
    const countRow = db.prepare('SELECT COUNT(*) AS count FROM vectors').get();
    const sampleRow = db
      .prepare('SELECT dimensions, model_id FROM vectors ORDER BY updated_at DESC LIMIT 1')
      .get();

    let storageBytes = 0;
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        const stat = fs.statSync(`${dbPath}${suffix}`);
        storageBytes += stat.size;
      } catch {
        // File may not exist
      }
    }

    return {
      vectorCount: Number(countRow?.count || 0),
      dimensions: Number(sampleRow?.dimensions || 0),
      modelId: typeof sampleRow?.model_id === 'string' ? sampleRow.model_id : '',
      storageBytes,
      dbPath,
      engine: 'sqlite',
    };
  }

  function closeAll() {
    for (const entry of dbHandles.values()) {
      try {
        entry.db.close();
      } catch {
        // Ignore close errors during shutdown
      }
    }
    dbHandles.clear();
    matrixCaches.clear();
  }

  return {
    upsert,
    query,
    delete: remove,
    cleanup,
    clear,
    getStatus,
    closeAll,
    getDbPath,
  };
}

module.exports = {
  createLocalVectorStoreManager,
  sanitizeProfileId,
};

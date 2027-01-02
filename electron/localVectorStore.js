'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function sanitizeProfileId(profileId) {
  const raw = typeof profileId === 'string' && profileId.trim() ? profileId.trim() : 'default';
  return raw.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 128) || 'default';
}

function normalizeModelFilter(modelId) {
  return typeof modelId === 'string' && modelId.length > 0 ? modelId : null;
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

  function makeCacheKey(safeId, modelFilter) {
    return `${safeId}::${modelFilter === null ? '*' : modelFilter}`;
  }

  function ensureCompositeSchema(db) {
    const table = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'vectors'")
      .get();

    if (!table) {
      db.exec(`
        CREATE TABLE vectors (
          repo_id TEXT NOT NULL,
          vector BLOB NOT NULL,
          dimensions INTEGER NOT NULL,
          model_id TEXT NOT NULL DEFAULT '',
          metadata_json TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (repo_id, model_id)
        );
        CREATE INDEX IF NOT EXISTS idx_vectors_model_id ON vectors(model_id);
      `);
      return;
    }

    const columns = db.prepare('PRAGMA table_info(vectors)').all();
    const modelIdCol = columns.find((col) => String(col.name) === 'model_id');
    const hasCompositePk = Boolean(modelIdCol && Number(modelIdCol.pk) > 0);
    if (hasCompositePk) {
      db.exec('CREATE INDEX IF NOT EXISTS idx_vectors_model_id ON vectors(model_id);');
      return;
    }

    // Migrate legacy single-PK (repo_id) table to composite PK (repo_id, model_id) atomically.
    db.exec('BEGIN');
    try {
      db.exec(`
        CREATE TABLE vectors_v2 (
          repo_id TEXT NOT NULL,
          vector BLOB NOT NULL,
          dimensions INTEGER NOT NULL,
          model_id TEXT NOT NULL DEFAULT '',
          metadata_json TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (repo_id, model_id)
        );
        INSERT OR REPLACE INTO vectors_v2 (repo_id, vector, dimensions, model_id, metadata_json, updated_at)
        SELECT repo_id, vector, dimensions, COALESCE(model_id, ''), metadata_json, updated_at
        FROM vectors;
        DROP TABLE vectors;
        ALTER TABLE vectors_v2 RENAME TO vectors;
        CREATE INDEX IF NOT EXISTS idx_vectors_model_id ON vectors(model_id);
      `);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  function getDb(profileId) {
    const safeId = sanitizeProfileId(profileId);
    let entry = dbHandles.get(safeId);
    if (entry) return entry;

    fs.mkdirSync(baseDir, { recursive: true });
    const dbPath = getDbPath(safeId);
    const db = new DatabaseSync(dbPath);
    try {
      db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
      `);
      ensureCompositeSchema(db);
    } catch (err) {
      try {
        db.close();
      } catch {
        // Ignore close errors so the migration error surfaces unchanged.
      }
      throw err;
    }
    entry = { db, dbPath, safeId, key: safeId };
    dbHandles.set(safeId, entry);
    return entry;
  }

  function invalidateCache(profileId) {
    const safeId = sanitizeProfileId(profileId);
    const prefix = `${safeId}::`;
    for (const key of Array.from(matrixCaches.keys())) {
      if (key.startsWith(prefix)) {
        matrixCaches.delete(key);
      }
    }
  }

  function loadMatrixCache(profileId, modelId) {
    const safeId = sanitizeProfileId(profileId);
    const modelFilter = normalizeModelFilter(modelId);
    const key = makeCacheKey(safeId, modelFilter);
    const existing = matrixCaches.get(key);
    if (existing) return existing;

    const { db } = getDb(safeId);
    const rawRows = modelFilter
      ? db
          .prepare(
            "SELECT repo_id, vector, dimensions, model_id, metadata_json FROM vectors WHERE model_id = ? OR model_id = '' ORDER BY CASE WHEN model_id = ? THEN 0 ELSE 1 END, updated_at DESC",
          )
          .all(modelFilter, modelFilter)
      : db
          .prepare(
            'SELECT repo_id, vector, dimensions, model_id, metadata_json FROM vectors ORDER BY updated_at DESC',
          )
          .all();

    // When both a model-specific row and a legacy empty-model_id row exist for the
    // same repo_id, keep the higher-priority row (exact model_id match first).
    const seenRepoIds = new Set();
    const rows = [];
    for (const row of rawRows) {
      const repoId = String(row.repo_id);
      if (modelFilter && seenRepoIds.has(repoId)) continue;
      seenRepoIds.add(repoId);
      rows.push(row);
    }

    if (rows.length === 0) {
      const empty = {
        count: 0,
        dimensions: 0,
        modelId: modelFilter ?? '',
        ids: [],
        metadata: [],
        matrix: new Float32Array(0),
      };
      matrixCaches.set(key, empty);
      return empty;
    }

    const targetDims = Number(rows[0].dimensions) || 0;
    const validRows = rows.filter((row) => Number(row.dimensions) === targetDims && targetDims > 0);
    const count = validRows.length;
    const matrix = new Float32Array(count * targetDims);
    const ids = new Array(count);
    const metadata = new Array(count);
    let resolvedModelId = modelFilter ?? '';

    for (let i = 0; i < count; i += 1) {
      const row = validRows[i];
      ids[i] = String(row.repo_id);
      if (!resolvedModelId && typeof row.model_id === 'string' && row.model_id) {
        resolvedModelId = row.model_id;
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
      modelId: resolvedModelId,
      ids,
      metadata,
      matrix,
    };
    matrixCaches.set(key, cache);
    return cache;
  }

  function upsert(profileId, vectors, modelId = '') {
    if (!Array.isArray(vectors) || vectors.length === 0) {
      return { upserted: 0 };
    }
    const normalizedModelId = typeof modelId === 'string' ? modelId : '';
    const { db } = getDb(profileId);
    const stmt = db.prepare(`
      INSERT INTO vectors (repo_id, vector, dimensions, model_id, metadata_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(repo_id, model_id) DO UPDATE SET
        vector = excluded.vector,
        dimensions = excluded.dimensions,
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
        stmt.run(item.id, blob, item.values.length, normalizedModelId, metadataJson, now);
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

    const cache = loadMatrixCache(profileId, opts.modelId);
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

  function remove(profileId, ids, modelId) {
    if (!Array.isArray(ids) || ids.length === 0) {
      return { deleted: 0 };
    }
    const modelFilter = normalizeModelFilter(modelId);
    const { db } = getDb(profileId);
    const stmt = modelFilter
      ? db.prepare("DELETE FROM vectors WHERE repo_id = ? AND (model_id = ? OR model_id = '')")
      : db.prepare('DELETE FROM vectors WHERE repo_id = ?');
    let deleted = 0;
    db.exec('BEGIN');
    try {
      for (const id of ids) {
        if (typeof id !== 'string' || !id) continue;
        const result = modelFilter ? stmt.run(id, modelFilter) : stmt.run(id);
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

  function cleanup(profileId, keepIds, modelId) {
    const keepSet = new Set(Array.isArray(keepIds) ? keepIds.map(String) : []);
    const modelFilter = normalizeModelFilter(modelId);
    const { db } = getDb(profileId);
    const existing = modelFilter
      ? db
          .prepare("SELECT DISTINCT repo_id FROM vectors WHERE model_id = ? OR model_id = ''")
          .all(modelFilter)
      : db.prepare('SELECT DISTINCT repo_id FROM vectors').all();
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
    return remove(profileId, toDelete, modelFilter);
  }

  function clear(profileId, modelId) {
    const modelFilter = normalizeModelFilter(modelId);
    const { db } = getDb(profileId);
    const result = modelFilter
      ? db.prepare("DELETE FROM vectors WHERE model_id = ? OR model_id = ''").run(modelFilter)
      : db.prepare('DELETE FROM vectors').run();
    try {
      db.exec('VACUUM');
    } catch {
      // Ignore VACUUM errors if WAL is busy
    }
    invalidateCache(profileId);
    return { deleted: Number(result?.changes || 0) };
  }

  function getStatus(profileId, modelId) {
    const modelFilter = normalizeModelFilter(modelId);
    const { db, dbPath } = getDb(profileId);
    const countRow = modelFilter
      ? db
          .prepare(
            "SELECT COUNT(DISTINCT repo_id) AS count FROM vectors WHERE model_id = ? OR model_id = ''",
          )
          .get(modelFilter)
      : db.prepare('SELECT COUNT(*) AS count FROM vectors').get();
    const totalCountRow = db.prepare('SELECT COUNT(*) AS count FROM vectors').get();
    const sampleRow = modelFilter
      ? db
          .prepare(
            "SELECT dimensions, model_id FROM vectors WHERE model_id = ? OR model_id = '' ORDER BY CASE WHEN model_id = ? THEN 0 ELSE 1 END, updated_at DESC LIMIT 1",
          )
          .get(modelFilter, modelFilter)
      : db
          .prepare('SELECT dimensions, model_id FROM vectors ORDER BY updated_at DESC LIMIT 1')
          .get();
    const breakdownRows = db
      .prepare(
        'SELECT model_id, COUNT(*) AS vector_count, MAX(dimensions) AS dimensions FROM vectors GROUP BY model_id ORDER BY vector_count DESC, model_id ASC',
      )
      .all();
    const modelBreakdown = breakdownRows.map((row) => ({
      modelId: typeof row.model_id === 'string' ? row.model_id : '',
      vectorCount: Number(row.vector_count || 0),
      dimensions: Number(row.dimensions || 0),
    }));

    let storageBytes = 0;
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        const stat = fs.statSync(`${dbPath}${suffix}`);
        storageBytes += stat.size;
      } catch {
        // File may not exist
      }
    }

    const resolvedModelId =
      typeof sampleRow?.model_id === 'string' && sampleRow.model_id
        ? sampleRow.model_id
        : (modelFilter ?? '');

    return {
      vectorCount: Number(countRow?.count || 0),
      totalVectorCount: Number(totalCountRow?.count || 0),
      dimensions: Number(sampleRow?.dimensions || 0),
      modelId: resolvedModelId,
      modelBreakdown,
      storageBytes,
      dbPath,
      engine: 'sqlite',
    };
  }

  function dropProfile(profileId) {
    const safeId = sanitizeProfileId(profileId);
    const cachePrefix = `${safeId}::`;
    for (const [key, entry] of Array.from(dbHandles.entries())) {
      if (entry.safeId !== safeId) continue;
      try {
        entry.db.close();
      } catch {
        // Ignore close errors so file cleanup can still proceed
      }
      dbHandles.delete(key);
    }
    for (const key of Array.from(matrixCaches.keys())) {
      if (key.startsWith(cachePrefix)) {
        matrixCaches.delete(key);
      }
    }
    const dbPath = getDbPath(safeId);
    let deletedFiles = 0;
    for (const suffix of ['', '-wal', '-shm']) {
      const filePath = `${dbPath}${suffix}`;
      const existed = fs.existsSync(filePath);
      fs.rmSync(filePath, { force: true });
      if (existed) deletedFiles += 1;
    }
    return { dropped: true, deletedFiles };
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

  function getOpenHandleCount() {
    return dbHandles.size;
  }

  return {
    upsert,
    query,
    delete: remove,
    cleanup,
    clear,
    getStatus,
    dropProfile,
    closeAll,
    getDbPath,
    getOpenHandleCount,
  };
}

module.exports = {
  createLocalVectorStoreManager,
  sanitizeProfileId,
};

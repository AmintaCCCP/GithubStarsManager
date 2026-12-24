'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { protocolError } = require('./pluginProtocol');

const MAX_STORAGE_KEY_LENGTH = 128;
const MAX_STORAGE_VALUE_BYTES = 64 * 1024;
const MAX_PLUGIN_STORAGE_BYTES = 1024 * 1024;
const PLUGIN_ID_RE = /^[a-z0-9]+(?:[.-][a-z0-9]+)+$/;

const FORBIDDEN_STORAGE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

function emptyStore() {
  return Object.create(null);
}

function validateKey(key) {
  if (typeof key !== 'string' || key.length === 0 || key.length > MAX_STORAGE_KEY_LENGTH) {
    throw protocolError('PLUGIN_STORAGE_KEY_INVALID', 'Plugin storage key is invalid');
  }
  if (FORBIDDEN_STORAGE_KEYS.has(key)) {
    throw protocolError('PLUGIN_STORAGE_KEY_INVALID', 'Plugin storage key is invalid');
  }
}

function storageDataPath(dataRoot, pluginId) {
  if (typeof dataRoot !== 'string' || !PLUGIN_ID_RE.test(pluginId)) {
    throw new TypeError('Plugin storage requires a data root and valid plugin id');
  }
  return path.join(path.resolve(dataRoot), `${pluginId}.json`);
}

function createPluginStorage({ dataRoot, pluginId }) {
  const dataPath = storageDataPath(dataRoot, pluginId);
  let cache = null;
  let loadPromise = null;
  const entryJson = new Map();
  const entryBytes = new Map();
  let totalEntriesBytes = 0;

  let activeWrite = null;
  let pendingWrite = null;
  let dirty = false;
  let committedSnapshot = null;

  function resetEntries() {
    entryJson.clear();
    entryBytes.clear();
    totalEntriesBytes = 0;
  }

  function populateEntries(store) {
    resetEntries();
    for (const key of Object.keys(store)) {
      const entry = `${JSON.stringify(key)}:${JSON.stringify(store[key])}`;
      const bytes = Buffer.byteLength(entry, 'utf8');
      entryJson.set(key, entry);
      entryBytes.set(key, bytes);
      totalEntriesBytes += bytes;
    }
  }

  async function ensureLoaded() {
    if (cache !== null) return cache;
    if (loadPromise !== null) return loadPromise;

    const pending = (async () => {
      let serialized;
      try {
        serialized = await fs.promises.readFile(dataPath, 'utf8');
      } catch (error) {
        if (error?.code === 'ENOENT') {
          resetEntries();
          cache = emptyStore();
          committedSnapshot = serializeCache();
          return cache;
        }
        throw error;
      }
      const parsed = JSON.parse(serialized);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        resetEntries();
        cache = emptyStore();
        committedSnapshot = serializeCache();
        return cache;
      }
      const nextCache = Object.assign(emptyStore(), parsed);
      populateEntries(nextCache);
      cache = nextCache;
      committedSnapshot = serializeCache();
      return cache;
    })();

    loadPromise = pending;
    try {
      return await pending;
    } finally {
      if (loadPromise === pending) loadPromise = null;
    }
  }

  function serializeCache() {
    return `{${Array.from(entryJson.values()).join(',')}}\n`;
  }

  async function writeSnapshotToDisk(serialized) {
    await fs.promises.mkdir(path.dirname(dataPath), { recursive: true });
    const temporaryPath = `${dataPath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await fs.promises.writeFile(temporaryPath, serialized, { encoding: 'utf8', mode: 0o600 });
      await fs.promises.rename(temporaryPath, dataPath);
    } catch (error) {
      try {
        await fs.promises.unlink(temporaryPath);
      } catch {
        // Preserve the original write error.
      }
      throw error;
    }
  }

  function startWrite() {
    dirty = false;
    const serialized = serializeCache();
    const current = writeSnapshotToDisk(serialized)
      .then(
        () => {
          committedSnapshot = serialized;
        },
        (error) => {
          // A write is atomic (temp file + rename), so after a failed write the disk still
          // contains the last committed snapshot. Restore the cache to that snapshot when
          // no newer mutation is queued; otherwise a later unrelated write would silently
          // persist the value whose set() already rejected.
          if (!dirty) restoreCommittedSnapshot();
          throw error;
        },
      )
      .finally(() => {
        if (activeWrite === current) activeWrite = null;
      });
    activeWrite = current;
    return current;
  }

  function restoreCommittedSnapshot() {
    if (cache === null || committedSnapshot === null) return;
    const restored = JSON.parse(committedSnapshot);
    for (const key of Object.keys(cache)) delete cache[key];
    Object.assign(cache, restored);
    populateEntries(cache);
  }

  function scheduleFlush() {
    dirty = true;
    if (!activeWrite) {
      return startWrite();
    }
    if (!pendingWrite) {
      const next = activeWrite
        .catch(() => {})
        .then(() => {
          if (pendingWrite === next) pendingWrite = null;
          if (!dirty) return undefined;
          return startWrite();
        });
      pendingWrite = next;
    }
    return pendingWrite;
  }

  return {
    async get(key) {
      validateKey(key);
      const stored = await ensureLoaded();
      const value = Object.hasOwn(stored, key) ? stored[key] : undefined;
      return value === undefined ? null : structuredClone(value);
    },
    async set(key, value) {
      validateKey(key);
      let serializedValue;
      try {
        serializedValue = JSON.stringify(value);
      } catch {
        throw protocolError(
          'PLUGIN_STORAGE_VALUE_INVALID',
          'Plugin storage value must be JSON serializable',
        );
      }
      if (typeof serializedValue !== 'string') {
        throw protocolError(
          'PLUGIN_STORAGE_VALUE_INVALID',
          'Plugin storage value must be JSON serializable',
        );
      }
      if (Buffer.byteLength(serializedValue, 'utf8') > MAX_STORAGE_VALUE_BYTES) {
        throw protocolError(
          'PLUGIN_STORAGE_VALUE_TOO_LARGE',
          'Plugin storage value exceeds the size limit',
        );
      }
      const normalizedValue = JSON.parse(serializedValue);
      const stored = await ensureLoaded();

      const entry = `${JSON.stringify(key)}:${serializedValue}`;
      const newEntryBytes = Buffer.byteLength(entry, 'utf8');
      const hadKey = entryBytes.has(key);
      const prevEntryBytes = hadKey ? entryBytes.get(key) : 0;
      const nextEntryCount = hadKey ? entryBytes.size : entryBytes.size + 1;
      const nextEntriesBytes = totalEntriesBytes - prevEntryBytes + newEntryBytes;
      const nextStoreBytes = 3 + nextEntriesBytes + Math.max(0, nextEntryCount - 1);
      if (nextStoreBytes > MAX_PLUGIN_STORAGE_BYTES) {
        throw protocolError('PLUGIN_STORAGE_QUOTA_EXCEEDED', 'Plugin storage quota exceeded');
      }

      stored[key] = normalizedValue;
      entryJson.set(key, entry);
      entryBytes.set(key, newEntryBytes);
      totalEntriesBytes = nextEntriesBytes;
      await scheduleFlush();
    },
    async delete(key) {
      validateKey(key);
      const stored = await ensureLoaded();
      const existed = Object.hasOwn(stored, key);
      if (existed) {
        delete stored[key];
        totalEntriesBytes -= entryBytes.get(key) || 0;
        entryJson.delete(key);
        entryBytes.delete(key);
        await scheduleFlush();
      }
      return existed;
    },
    async flush() {
      if (loadPromise) {
        await loadPromise.catch(() => {});
      }
      while (activeWrite || pendingWrite || dirty) {
        if (pendingWrite) {
          await pendingWrite;
        } else if (activeWrite) {
          await activeWrite;
        } else if (dirty) {
          await scheduleFlush();
        }
      }
    },
  };
}

/**
 * Deletes the isolated storage file of an uninstalled plugin and any leftover temporary file.
 * Missing files are not an error; returns false when the data could not be removed.
 */
function removePluginStorage({ dataRoot, pluginId }) {
  const dataPath = storageDataPath(dataRoot, pluginId);
  let removed = true;
  try {
    fs.rmSync(dataPath, { force: true });
  } catch (error) {
    if (error?.code !== 'ENOENT') removed = false;
  }
  const directory = path.dirname(dataPath);
  const prefix = `${path.basename(dataPath)}.`;
  try {
    for (const entry of fs.readdirSync(directory)) {
      if (entry.startsWith(prefix) && entry.endsWith('.tmp')) {
        try {
          fs.rmSync(path.join(directory, entry), { force: true });
        } catch (error) {
          if (error?.code !== 'ENOENT') removed = false;
        }
      }
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') removed = false;
  }
  return removed;
}

module.exports = {
  MAX_PLUGIN_STORAGE_BYTES,
  MAX_STORAGE_KEY_LENGTH,
  MAX_STORAGE_VALUE_BYTES,
  createPluginStorage,
  removePluginStorage,
};

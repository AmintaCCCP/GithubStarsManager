'use strict';

/**
 * Diagnostics disk kernel — the single JSONL journal for everything the
 * renderer bridge and the main process record.
 *
 * File layout: `<logsDir>/diagnostics-YYYY-MM-DD.jsonl`, one entry per line,
 * rotated per day. Budgets: maxFileBytes per day file (5MB normal / 20MB debug),
 * maxTotalBytes across the directory (20MB / 40MB), maxFiles days retained.
 * Startup and rotation cleanup removes over-budget files; every cleanup or
 * write failure degrades silently to an in-memory ring — never throws into
 * business code paths, never blocks startup or quit.
 *
 * Flood control: main-process entries (source !== 'frontend') with identical
 * module+level+message collapse into one entry with repeatCount per 10s window
 * (retry storms / offline polling stop flooding the journal). Renderer batches
 * arrive already aggregated and are ingested verbatim — no double counting.
 * `error`-level entries bypass aggregation entirely: crash evidence must hit
 * disk immediately.
 *
 * Dependency injection (fs/clock/uuid/sanitizer) keeps this unit-testable the
 * same way desktopPrefs.js is.
 */

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const redact = require('./redact');

const LEVELS = new Set(['debug', 'info', 'warn', 'error']);
const REPEAT_WINDOW_MS = 10_000;
/** Max entries accepted per renderer batch (bridge flushes at 32 / 2s). */
const MAX_INGEST_BATCH = 200;
/** In-memory fallback ring used when disk writes fail. */
const MEMORY_RING_SIZE = 1000;
const MODULE_MAX_LENGTH = 200;
const MESSAGE_MAX_LENGTH = 4000;
const DATA_MAX_JSON_LENGTH = 32 * 1024;
const DEFAULT_TAIL_CHUNK_BYTES = 64 * 1024;
const FILENAME_RE = /^diagnostics-(\d{4}-\d{2}-\d{2})\.jsonl$/;

function isoDay(date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

function resolveBudget(value, fallback) {
  if (typeof value === 'function') {
    try {
      const resolved = Number(value());
      return Number.isFinite(resolved) && resolved > 0 ? resolved : fallback;
    } catch {
      return fallback;
    }
  }
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * Resolve an async fs.promises-compatible interface from fsImpl, falling back
 * to thin async wrappers around sync methods when a minimal test mock omits
 * `promises`.
 */
function getFsPromises(fsImpl) {
  if (fsImpl && fsImpl.promises) return fsImpl.promises;
  return {
    mkdir: async (p, opts) => fsImpl.mkdirSync(p, opts),
    readdir: async (p) => fsImpl.readdirSync(p),
    stat: async (p) => fsImpl.statSync(p),
    rm: async (p, opts) => fsImpl.rmSync(p, opts),
    readFile: async (p, enc) => fsImpl.readFileSync(p, enc),
    appendFile: async (p, data, enc) => fsImpl.appendFileSync(p, data, enc),
  };
}

/**
 * Read non-empty lines from a UTF-8 file from EOF backward in fixed-size raw
 * byte chunks (default 64 KiB). Carries raw bytes across chunk boundaries so
 * multi-byte UTF-8 sequences split across chunks are never corrupted.
 *
 * Calls `onLine(line)` from newest to oldest; returning `false` stops reading
 * immediately and closes the file handle. Falls back to `promises.readFile`
 * when an injected `fsImpl` does not provide `promises.open`.
 */
async function readLinesReverse(
  filePath,
  onLine,
  { fsImpl = fs, chunkSize = DEFAULT_TAIL_CHUNK_BYTES } = {},
) {
  const fsp = getFsPromises(fsImpl);
  if (typeof fsp.open !== 'function') {
    let content;
    try {
      content = await fsp.readFile(filePath, 'utf8');
    } catch {
      return;
    }
    const lines = content.split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      if (!line) continue;
      if (onLine(line) === false) return;
    }
    return;
  }

  let fh;
  try {
    fh = await fsp.open(filePath, 'r');
  } catch {
    return;
  }

  try {
    const st = await fh.stat();
    let position = st.size;
    if (!Number.isFinite(position) || position <= 0) return;

    const effectiveChunk =
      Number.isFinite(chunkSize) && chunkSize > 0
        ? Math.max(1, Math.trunc(chunkSize))
        : DEFAULT_TAIL_CHUNK_BYTES;
    const readBuf = Buffer.allocUnsafe(effectiveChunk);
    let carry = Buffer.alloc(0);

    while (position > 0) {
      const readLen = Math.min(effectiveChunk, position);
      position -= readLen;

      let totalRead = 0;
      while (totalRead < readLen) {
        const { bytesRead } = await fh.read(
          readBuf,
          totalRead,
          readLen - totalRead,
          position + totalRead,
        );
        if (bytesRead <= 0) break;
        totalRead += bytesRead;
      }
      if (totalRead === 0) break;

      const chunk = readBuf.subarray(0, totalRead);
      const combined = carry.length > 0 ? Buffer.concat([chunk, carry]) : chunk;

      let lineEnd = combined.length;
      while (lineEnd > 0) {
        const nlIndex = combined.lastIndexOf(0x0a, lineEnd - 1);
        if (nlIndex === -1) break;
        if (nlIndex + 1 < lineEnd) {
          const line = combined.toString('utf8', nlIndex + 1, lineEnd);
          if (onLine(line) === false) return;
        }
        lineEnd = nlIndex;
      }

      carry = lineEnd > 0 ? Buffer.from(combined.subarray(0, lineEnd)) : Buffer.alloc(0);
    }

    if (carry.length > 0) {
      onLine(carry.toString('utf8'));
    }
  } catch {
    // Unreadable or vanished file — treat as empty.
  } finally {
    try {
      await fh.close();
    } catch {
      /* ignore close failure */
    }
  }
}

function createDiagLogger({
  logsDir,
  fsImpl = fs,
  now = () => new Date(),
  newId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  sessionId = randomUUID(),
  maxFileBytes = 5 * 1024 * 1024,
  maxTotalBytes = 20 * 1024 * 1024,
  maxFiles = 7,
  source = 'main',
  sanitizer = redact,
  aggregateOwnEntries = true,
  tailChunkBytes = DEFAULT_TAIL_CHUNK_BYTES,
} = {}) {
  if (typeof logsDir !== 'string' || logsDir.trim() === '') {
    throw new TypeError('diagLogger requires a logsDir');
  }

  const fsp = getFsPromises(fsImpl);
  let initialized = false;
  let cleanupStarted = false;
  let degraded = false;
  let saturated = false;
  let currentDay = null;
  let currentFilePath = null;
  let currentFileSize = 0;
  const memoryRing = [];
  /** key -> { entry, count, flushAt, timer } for own-entry flood aggregation */
  const aggregations = new Map();
  /** Pending writes waiting for the next coalesced async appendFile batch. */
  const pendingQueue = [];
  let drainScheduled = false;
  let writeChain = Promise.resolve();

  const filePathFor = (day) => path.join(logsDir, `diagnostics-${day}.jsonl`);

  function pushMemoryRing(entry) {
    memoryRing.push(entry);
    if (memoryRing.length > MEMORY_RING_SIZE) memoryRing.shift();
  }

  /** Startup/rotation housekeeping using async fs.promises. Failure never throws. */
  async function cleanupExpired() {
    try {
      const cutoff = new Date(now().getTime() - (maxFiles - 1) * 86_400_000);
      const cutoffDay = isoDay(cutoff);
      const files = [];
      const names = await fsp.readdir(logsDir);
      for (const name of names) {
        const match = FILENAME_RE.exec(name);
        if (!match) continue;
        if (match[1] < cutoffDay) {
          try {
            await fsp.rm(path.join(logsDir, name), { force: true });
          } catch {
            /* keep going */
          }
          continue;
        }
        let size = 0;
        try {
          size = (await fsp.stat(path.join(logsDir, name))).size;
        } catch {
          size = 0;
        }
        files.push({ name, day: match[1], size });
      }
      let total = files.reduce((sum, f) => sum + f.size, 0);
      const budget = resolveBudget(maxTotalBytes, 20 * 1024 * 1024);
      for (const f of files.sort((a, b) => (a.day < b.day ? -1 : 1))) {
        if (total <= budget) break;
        try {
          await fsp.rm(path.join(logsDir, f.name), { force: true });
          total -= f.size;
        } catch {
          break;
        }
      }
    } catch {
      // Cleanup is best-effort; the journal keeps working without it.
    }
  }

  async function ensureInitializedAsync(initialDay) {
    if (!initialized) {
      try {
        await fsp.mkdir(logsDir, { recursive: true });
        if (!initialized) {
          const day = initialDay || isoDay(now());
          const filePath = filePathFor(day);
          let fileSize = 0;
          try {
            fileSize = (await fsp.stat(filePath)).size;
          } catch {
            fileSize = 0;
          }
          // Re-check after awaits: flushSync() may have initialized state synchronously.
          if (!initialized) {
            currentDay = day;
            currentFilePath = filePath;
            currentFileSize = fileSize;
            initialized = true;
          }
        }
      } catch {
        if (!initialized) {
          initialized = true;
          degraded = true;
        }
      }
    }
    if (!cleanupStarted) {
      cleanupStarted = true;
      await cleanupExpired();
    }
  }

  function ensureInitializedSync(initialDay) {
    if (initialized) return;
    initialized = true;
    try {
      fsImpl.mkdirSync(logsDir, { recursive: true });
      const day = initialDay || isoDay(now());
      currentDay = day;
      currentFilePath = filePathFor(day);
      try {
        currentFileSize = fsImpl.statSync(currentFilePath).size;
      } catch {
        currentFileSize = 0;
      }
    } catch {
      degraded = true;
    }
  }

  async function rotateToDayAsync(day) {
    if (day === currentDay) return;
    const filePath = filePathFor(day);
    let fileSize;
    try {
      fileSize = (await fsp.stat(filePath)).size;
    } catch {
      fileSize = 0;
    }
    // Re-check after await: flushSync() may have already rotated to this day.
    if (day !== currentDay) {
      currentDay = day;
      currentFilePath = filePath;
      saturated = false;
      currentFileSize = fileSize;
    }
    await cleanupExpired();
  }

  function rotateToDaySync(day) {
    if (day === currentDay) return;
    currentDay = day;
    currentFilePath = filePathFor(day);
    saturated = false;
    try {
      currentFileSize = fsImpl.statSync(currentFilePath).size;
    } catch {
      currentFileSize = 0;
    }
  }

  function truncateString(value, maxLength) {
    if (value.length <= maxLength) return value;
    return value.slice(0, maxLength) + '…[truncated]';
  }

  function sanitizeData(data) {
    const cleaned = sanitizer.sanitizeForLog(data);
    if (typeof cleaned === 'string') return truncateString(cleaned, DATA_MAX_JSON_LENGTH);
    if (cleaned === null || cleaned === undefined) return undefined;
    try {
      const json = JSON.stringify(cleaned);
      if (typeof json === 'string' && json.length > DATA_MAX_JSON_LENGTH) {
        return { truncated: true, preview: truncateString(json, DATA_MAX_JSON_LENGTH) };
      }
    } catch {
      return { unserializable: true };
    }
    return cleaned;
  }

  /** Normalize + sanitize one raw entry into its journal shape. */
  function normalizeEntry(raw, defaultSource) {
    const entrySource =
      raw && (raw.source === 'frontend' || raw.source === 'plugins') ? raw.source : defaultSource;
    const level = raw && LEVELS.has(raw.level) ? raw.level : 'info';
    const entry = {
      id: typeof raw?.id === 'string' && raw.id ? raw.id.slice(0, 64) : newId(),
      timestamp:
        typeof raw?.timestamp === 'string' && raw.timestamp ? raw.timestamp : now().toISOString(),
      level,
      source: entrySource,
      module: truncateString(
        typeof raw?.module === 'string' && raw.module ? raw.module : 'electron.unknown',
        MODULE_MAX_LENGTH,
      ),
      message: truncateString(
        typeof raw?.message === 'string' ? raw.message : String(raw?.message ?? ''),
        MESSAGE_MAX_LENGTH,
      ),
      sessionId,
    };
    const message = sanitizer.sanitizeForLog(entry.message);
    entry.message =
      typeof message === 'string' ? truncateString(message, MESSAGE_MAX_LENGTH) : entry.message;
    if (raw && raw.data !== undefined && raw.data !== null) {
      const data = sanitizeData(raw.data);
      if (data !== undefined) entry.data = data;
    }
    const repeatCount = Number(raw?.repeatCount);
    if (Number.isFinite(repeatCount) && repeatCount > 1)
      entry.repeatCount = Math.min(Math.trunc(repeatCount), 10_000);
    return entry;
  }

  function createSaturationMarker(budget) {
    return normalizeEntry(
      {
        level: 'warn',
        module: 'electron.diagLogger',
        message: `Daily diagnostics budget reached (${Math.round(budget / 1024 / 1024)}MB); further entries buffer in memory until tomorrow`,
      },
      source,
    );
  }

  async function flushPreparedBatchAsync(filePath, linesToWrite, diskEntries, overflowEntries) {
    if (linesToWrite.length > 0) {
      try {
        await fsp.appendFile(filePath, linesToWrite.join(''), 'utf8');
      } catch {
        degraded = true;
        for (const entry of diskEntries) pushMemoryRing(entry);
      }
    }
    for (const entry of overflowEntries) pushMemoryRing(entry);
  }

  function flushPreparedBatchSync(filePath, linesToWrite, diskEntries, overflowEntries) {
    if (linesToWrite.length > 0) {
      try {
        fsImpl.appendFileSync(filePath, linesToWrite.join(''), 'utf8');
      } catch {
        degraded = true;
        for (const entry of diskEntries) pushMemoryRing(entry);
      }
    }
    for (const entry of overflowEntries) pushMemoryRing(entry);
  }

  function prepareDayBatch(items) {
    const linesToWrite = [];
    const diskEntries = [];
    const overflowEntries = [];

    for (const item of items) {
      const line = JSON.stringify(item.entry) + '\n';
      const bytes = Buffer.byteLength(line, 'utf8');
      const budget = resolveBudget(maxFileBytes, 5 * 1024 * 1024);
      if (currentFileSize + bytes > budget) {
        if (!saturated) {
          saturated = true;
          // Record the saturation itself before stopping writes for today
          // (overruns the budget by at most this one marker line).
          const marker = createSaturationMarker(budget);
          const markerLine = JSON.stringify(marker) + '\n';
          currentFileSize += Buffer.byteLength(markerLine, 'utf8');
          linesToWrite.push(markerLine);
        }
        overflowEntries.push(item.entry);
        continue;
      }
      currentFileSize += bytes;
      linesToWrite.push(line);
      diskEntries.push(item.entry);
    }

    return { linesToWrite, diskEntries, overflowEntries };
  }

  function spliceDayPrefix(day) {
    let batchEnd = 0;
    while (batchEnd < pendingQueue.length && pendingQueue[batchEnd].day === day) {
      batchEnd += 1;
    }
    return pendingQueue.splice(0, batchEnd);
  }

  /**
   * Drain queued entries asynchronously, coalescing consecutive entries for the
   * same day into a single `fs.promises.appendFile` call while preserving
   * `maxFileBytes`, saturation markers, and `memoryRing` fallback order.
   *
   * Entries remain in `pendingQueue` across `ensureInitializedAsync` and
   * `rotateToDayAsync` awaits so a synchronous `flushSync()` during shutdown
   * can still observe and drain every unsubmitted item.
   */
  async function drainQueueAsync() {
    while (pendingQueue.length > 0) {
      const firstDay = pendingQueue[0].day;
      await ensureInitializedAsync(firstDay);
      if (pendingQueue.length === 0) break;

      if (degraded) {
        const items = pendingQueue.splice(0, pendingQueue.length);
        for (const item of items) pushMemoryRing(item.entry);
        break;
      }

      const targetDay = pendingQueue[0].day;
      if (targetDay !== currentDay) {
        await rotateToDayAsync(targetDay);
        if (pendingQueue.length === 0) break;
        if (degraded) {
          const items = pendingQueue.splice(0, pendingQueue.length);
          for (const item of items) pushMemoryRing(item.entry);
          break;
        }
        if (pendingQueue[0].day !== currentDay) continue;
      }

      const items = spliceDayPrefix(currentDay);
      const { linesToWrite, diskEntries, overflowEntries } = prepareDayBatch(items);

      if (linesToWrite.length > 0 || overflowEntries.length > 0) {
        await flushPreparedBatchAsync(currentFilePath, linesToWrite, diskEntries, overflowEntries);
      }
    }
  }

  /**
   * Synchronously drain all queued entries via `appendFileSync`. Used on
   * `will-quit` so shutdown never loses buffered tail logs or hangs on async I/O.
   */
  function drainQueueSync() {
    while (pendingQueue.length > 0) {
      const firstDay = pendingQueue[0].day;
      ensureInitializedSync(firstDay);
      if (degraded) {
        const items = pendingQueue.splice(0, pendingQueue.length);
        for (const item of items) pushMemoryRing(item.entry);
        return;
      }

      const targetDay = pendingQueue[0].day;
      if (targetDay !== currentDay) {
        rotateToDaySync(targetDay);
      }

      const items = spliceDayPrefix(currentDay);
      const { linesToWrite, diskEntries, overflowEntries } = prepareDayBatch(items);

      if (linesToWrite.length > 0 || overflowEntries.length > 0) {
        flushPreparedBatchSync(currentFilePath, linesToWrite, diskEntries, overflowEntries);
      }
    }
  }

  function scheduleDrain() {
    if (drainScheduled) return;
    drainScheduled = true;
    writeChain = writeChain
      .then(() => {
        drainScheduled = false;
        return drainQueueAsync();
      })
      .catch(() => {
        drainScheduled = false;
      });
  }

  async function waitForWrites() {
    while (pendingQueue.length > 0 || drainScheduled) {
      if (pendingQueue.length > 0 && !drainScheduled) scheduleDrain();
      await writeChain;
    }
    await writeChain;
  }

  // Enqueue a normalized entry for coalesced async append (or push straight to
  // memoryRing when already degraded).
  function writeEntry(entry, { schedule = true } = {}) {
    if (degraded) {
      pushMemoryRing(entry);
      return;
    }
    pendingQueue.push({ day: isoDay(now()), entry });
    if (schedule) scheduleDrain();
  }

  function flushAggregation(key, { schedule = true } = {}) {
    const active = aggregations.get(key);
    if (!active) return;
    aggregations.delete(key);
    if (active.timer) clearTimeout(active.timer);
    const entry = { ...active.entry, timestamp: now().toISOString() };
    if (active.count > 1) entry.repeatCount = active.count;
    writeEntry(entry, { schedule });
  }

  /**
   * Record a main-process entry. Non-error levels collapse repeats per
   * 10s window (first occurrence is held until the window closes so the
   * written line can carry the final repeatCount); errors enqueue immediately
   * as crash evidence.
   */
  function record(raw) {
    try {
      const level = LEVELS.has(raw?.level) ? raw.level : 'info';
      if (!aggregateOwnEntries || level === 'error' || raw?.repeatCount > 1) {
        writeEntry(normalizeEntry(raw, source));
        return;
      }
      const probe = normalizeEntry(raw, source);
      const key = `${probe.module}\n${probe.level}\n${probe.message}`;
      const existing = aggregations.get(key);
      const current = now().getTime();
      if (existing && current < existing.flushAt) {
        existing.count += 1;
        return;
      }
      if (existing) flushAggregation(key);
      const timer = setTimeout(() => flushAggregation(key), REPEAT_WINDOW_MS + 5);
      if (typeof timer.unref === 'function') timer.unref();
      aggregations.set(key, {
        entry: probe,
        count: 1,
        flushAt: current + REPEAT_WINDOW_MS,
        timer,
      });
    } catch {
      // Recording must never break the caller.
    }
  }

  /**
   * Ingest a validated renderer batch. Renderer entries are already
   * sanitized and flood-aggregated on the bridge side; no second-stage
   * aggregation is applied to source=frontend entries.
   */
  function ingestRenderer(entries) {
    try {
      if (!Array.isArray(entries)) return { success: false, error: 'entries must be an array' };
      const batch = entries.slice(0, MAX_INGEST_BATCH);
      let queued = false;
      for (const raw of batch) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
        writeEntry(normalizeEntry({ ...raw, source: 'frontend' }, 'frontend'), { schedule: false });
        queued = true;
      }
      if (queued && !degraded) scheduleDrain();
      return { success: true, accepted: Math.min(batch.length, MAX_INGEST_BATCH) };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  function entryMatchesFilters(entry, { since, level, sources }) {
    if (since && entry.timestamp < since) return false;
    if (level && LEVELS.has(level)) {
      const order = ['debug', 'info', 'warn', 'error'];
      if (order.indexOf(entry.level) < order.indexOf(level)) return false;
    }
    if (sources && !sources.includes(entry.source)) return false;
    return true;
  }

  /** Read the newest journal entries matching the filters (chronological). */
  async function readTail({ since, level, sources, limit = 2000 } = {}) {
    await waitForWrites();
    const wanted = Number.isFinite(limit) && limit > 0 ? Math.min(Math.trunc(limit), 5000) : 2000;
    const baseTime = now().getTime();
    // Subtracting exactly 24h per step always lands on distinct local calendar
    // days (DST shifts are ±1h), so each candidate file is visited once.
    const diskEntries = [];
    for (let i = 0; i < maxFiles && diskEntries.length < wanted; i++) {
      const day = isoDay(new Date(baseTime - i * 86_400_000));
      const filePath = filePathFor(day);
      await readLinesReverse(
        filePath,
        (line) => {
          try {
            const entry = JSON.parse(line);
            if (entry && typeof entry === 'object' && typeof entry.timestamp === 'string') {
              if (entryMatchesFilters(entry, { since, level, sources })) {
                diskEntries.push(entry);
                if (diskEntries.length >= wanted) return false;
              }
            }
          } catch {
            // A torn/partial trailing line is expected after crashes; skip it.
          }
          return true;
        },
        { fsImpl, chunkSize: tailChunkBytes },
      );
    }
    // Newest-first collection → reverse to chronological so equal
    // timestamps keep their original order under the stable sort below.
    diskEntries.reverse();
    // Merge the memory ring BEFORE applying the cap: when the daily file
    // saturates, the newest records live in the ring and must not be crowded
    // out by older on-disk entries.
    const merged = [...diskEntries];
    for (const entry of memoryRing) {
      if (entryMatchesFilters(entry, { since, level, sources })) merged.push(entry);
    }
    merged.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    return merged.slice(-wanted);
  }

  /**
   * Drain pending aggregation windows and queued writes synchronously via
   * `appendFileSync` (used on `will-quit` so shutdown never loses tail logs
   * or hangs on async I/O).
   */
  function flushSync() {
    for (const key of Array.from(aggregations.keys())) flushAggregation(key, { schedule: false });
    drainQueueSync();
  }

  /** Drain pending aggregation windows and await the async write queue. */
  async function flush() {
    for (const key of Array.from(aggregations.keys())) flushAggregation(key, { schedule: false });
    if (pendingQueue.length > 0 && !degraded) scheduleDrain();
    await waitForWrites();
  }

  /**
   * Serialized clear: cancel pending aggregations, drop queued writes and
   * in-memory ring entries, wait for any in-flight write batch to settle,
   * remove all `diagnostics-*.jsonl` files in `logsDir`, and reset file state.
   */
  async function clear() {
    for (const active of aggregations.values()) {
      if (active.timer) clearTimeout(active.timer);
    }
    aggregations.clear();
    pendingQueue.length = 0;
    memoryRing.length = 0;

    const op = writeChain
      .catch(() => {})
      .then(async () => {
        memoryRing.length = 0;
        try {
          const names = await fsp.readdir(logsDir);
          for (const name of names) {
            if (!FILENAME_RE.test(name)) continue;
            const targetPath = path.join(logsDir, name);
            if (typeof fsp.lstat === 'function') {
              let entryStat;
              try {
                entryStat = await fsp.lstat(targetPath);
              } catch (statError) {
                if (statError && statError.code === 'ENOENT') continue;
                throw statError;
              }
              if (!entryStat.isFile() && !entryStat.isSymbolicLink()) continue;
            }
            await fsp.rm(targetPath, { force: true });
          }
        } catch (error) {
          if (error && error.code !== 'ENOENT') {
            throw error;
          }
        }
        currentDay = null;
        currentFilePath = null;
        currentFileSize = 0;
        saturated = false;
        degraded = false;
        initialized = false;
      });
    writeChain = op.catch(() => {});
    await op;
  }

  function stats() {
    return {
      sessionId,
      degraded,
      saturated,
      memoryRing: memoryRing.length,
      pendingAggregations: aggregations.size,
      currentDay,
      currentFileSize,
    };
  }

  return { record, ingestRenderer, readTail, flush, flushSync, clear, stats, sessionId };
}

module.exports = {
  createDiagLogger,
  readLinesReverse,
  REPEAT_WINDOW_MS,
  MAX_INGEST_BATCH,
  DEFAULT_TAIL_CHUNK_BYTES,
};

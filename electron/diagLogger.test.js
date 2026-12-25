'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { createDiagLogger, readLinesReverse, MAX_INGEST_BATCH } = require('./diagLogger');

/** Minimal in-memory fs standing in for node:fs (DI like desktopPrefs.test.js). */
function createFakeFs({ failAppend = false, failAsyncAppend = false, omitOpen = false } = {}) {
  const files = new Map();
  const dirname = (p) => p.replace(/[/\\][^/\\]+$/, '');
  const basename = (p) => p.replace(/^.*[/\\]/, '');
  const counters = {
    appendCalls: 0,
    syncAppendCalls: 0,
    mkdirSyncCalls: 0,
    readCalls: 0,
    readFileCalls: 0,
  };

  const readdirSync = (dir) => {
    const names = new Set();
    for (const key of files.keys()) {
      if (dirname(key) === dir) names.add(basename(key));
    }
    return Array.from(names);
  };
  const statSync = (p) => {
    if (!files.has(p)) throw new Error(`ENOENT: ${p}`);
    return { size: Buffer.byteLength(files.get(p), 'utf8') };
  };
  const rmSync = (p) => {
    files.delete(p);
  };
  const readFileSync = (p) => {
    if (!files.has(p)) throw new Error(`ENOENT: ${p}`);
    return files.get(p);
  };
  const appendFileSync = (p, line) => {
    counters.syncAppendCalls += 1;
    if (failAppend) throw new Error('EIO: write failed');
    files.set(p, (files.get(p) || '') + line);
  };

  const promises = {
    async mkdir() {
      /* tree is implicit */
    },
    async readdir(dir) {
      return readdirSync(dir);
    },
    async stat(p) {
      return statSync(p);
    },
    async rm(p) {
      rmSync(p);
    },
    async readFile(p) {
      counters.readFileCalls += 1;
      return readFileSync(p);
    },
    async appendFile(p, line) {
      counters.appendCalls += 1;
      if (failAppend || failAsyncAppend) throw new Error('EIO: async write failed');
      files.set(p, (files.get(p) || '') + line);
    },
  };

  if (!omitOpen) {
    promises.open = async (p) => {
      if (!files.has(p)) throw new Error(`ENOENT: ${p}`);
      const buf = Buffer.from(files.get(p), 'utf8');
      let closed = false;
      return {
        async stat() {
          if (closed) throw new Error('EBADF');
          return { size: buf.length };
        },
        async read(target, offset, length, position) {
          if (closed) throw new Error('EBADF');
          counters.readCalls += 1;
          const start = Math.max(0, position);
          const end = Math.min(buf.length, start + length);
          const bytesRead = Math.max(0, end - start);
          if (bytesRead > 0) buf.copy(target, offset, start, end);
          return { bytesRead, buffer: target };
        },
        async close() {
          closed = true;
        },
      };
    };
  }

  return {
    files,
    counters,
    mkdirSync() {
      counters.mkdirSyncCalls += 1;
    },
    readdirSync,
    statSync,
    accessSync(p) {
      if (!files.has(p)) throw new Error(`ENOENT: ${p}`);
    },
    rmSync,
    readFileSync,
    appendFileSync,
    promises,
  };
}

function createLogger({ clockMs = 1_700_000_000_000, ...options } = {}) {
  const fsImpl = createFakeFs(options.fsOverrides || {});
  const state = { nowMs: clockMs };
  const logger = createDiagLogger({
    logsDir: '/tmp/user-data/logs/diagnostics',
    fsImpl,
    now: () => new Date(state.nowMs),
    newId: (() => {
      let n = 0;
      return () => `id-${++n}`;
    })(),
    sessionId: 'session-fixed',
    ...options,
  });
  return { logger, fsImpl, state };
}

const dayFile = (ms) => {
  const d = new Date(ms);
  const day = new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  return path.join('/tmp/user-data/logs/diagnostics', `diagnostics-${day}.jsonl`);
};

async function readLines(fsImpl, filePath) {
  const content = fsImpl.files.get(filePath) || '';
  return content
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

describe('diagLogger record/flush', () => {
  it('writes sanitized JSONL entries with sessionId to the daily file', async () => {
    const { logger, fsImpl } = createLogger();
    logger.record({
      level: 'warn',
      module: 'electron.test',
      message: 'hello',
      data: { token: 'abcdefghijklmnopqrst' },
    });
    await logger.flush();
    const lines = await readLines(fsImpl, dayFile(1_700_000_000_000));
    assert.equal(lines.length, 1);
    assert.equal(lines[0].level, 'warn');
    assert.equal(lines[0].source, 'main');
    assert.equal(lines[0].sessionId, 'session-fixed');
    assert.equal(lines[0].data.token, '***qrst');
    assert.equal(lines[0].message, 'hello');
    assert.ok(lines[0].id);
    assert.ok(lines[0].timestamp);
  });

  it('collapses repeated module+level+message within the window into one repeatCount entry', async () => {
    const { logger, fsImpl } = createLogger();
    for (let i = 0; i < 5; i++) {
      logger.record({ level: 'info', module: 'm', message: 'same text' });
      // 1s apart, inside the same 10s window
      await new Promise((r) => setTimeout(r, 1));
    }
    await logger.flush();
    const lines = await readLines(fsImpl, dayFile(1_700_000_000_000));
    assert.equal(lines.length, 1);
    assert.equal(lines[0].repeatCount, 5);
    assert.equal(lines[0].message, 'same text');
  });

  it('writes error entries immediately without aggregation', async () => {
    const { logger, fsImpl } = createLogger();
    logger.record({ level: 'error', module: 'm', message: 'boom' });
    logger.record({ level: 'error', module: 'm', message: 'boom' });
    await logger.flush();
    const lines = await readLines(fsImpl, dayFile(1_700_000_000_000));
    assert.equal(lines.length, 2);
    assert.ok(!('repeatCount' in lines[0]));
  });

  it('records an expired window as its own entry when the same key repeats later', async () => {
    const { logger, fsImpl, state } = createLogger();
    logger.record({ level: 'info', module: 'm', message: 'tick' });
    state.nowMs += 20_000;
    logger.record({ level: 'info', module: 'm', message: 'tick' });
    await logger.flush();
    const lines = await readLines(fsImpl, dayFile(1_700_000_000_000));
    // First held window flushed on repeat-after-expiry, second window flushed by flush()
    assert.equal(lines.length, 2);
  });

  it('never throws when recording garbage', () => {
    const { logger } = createLogger();
    assert.doesNotThrow(() => logger.record(null));
    assert.doesNotThrow(() => logger.record(undefined));
    assert.doesNotThrow(() => logger.record({ level: 'nope', module: 42, message: {} }));
  });
});

describe('diagLogger ingestRenderer', () => {
  it('stores frontend entries without second-stage aggregation', async () => {
    const { logger, fsImpl } = createLogger();
    const entry = () => ({
      id: 'x',
      timestamp: new Date(1_700_000_000_000).toISOString(),
      level: 'warn',
      module: 'ui',
      message: 'same',
      source: 'frontend',
      repeatCount: 3,
    });
    const result = logger.ingestRenderer([entry(), entry()]);
    assert.equal(result.success, true);
    await logger.flush();
    const lines = await readLines(fsImpl, dayFile(1_700_000_000_000));
    assert.equal(lines.length, 2);
    assert.equal(lines[0].source, 'frontend');
    assert.equal(lines[0].repeatCount, 3);
  });

  it('caps batch size and re-sanitizes entries at write time', async () => {
    const { logger, fsImpl } = createLogger();
    const batch = Array.from({ length: MAX_INGEST_BATCH + 50 }, (_, i) => ({
      id: `e${i}`,
      timestamp: new Date().toISOString(),
      level: 'error',
      module: 'ui',
      message: `ghp_${'b'.repeat(36)}`,
      source: 'frontend',
    }));
    const result = logger.ingestRenderer(batch);
    assert.equal(result.success, true);
    assert.equal(result.accepted, MAX_INGEST_BATCH);
    await logger.flush();
    const lines = await readLines(fsImpl, dayFile(1_700_000_000_000));
    assert.equal(lines.length, MAX_INGEST_BATCH);
    assert.equal(lines[0].message, '***bbbb');
  });

  it('rejects non-array payloads', () => {
    const { logger } = createLogger();
    assert.equal(logger.ingestRenderer('nope').success, false);
    assert.equal(logger.ingestRenderer(null).success, false);
  });
});

describe('diagLogger readTail', () => {
  it('returns entries chronologically with filters applied', async () => {
    const { logger } = createLogger();
    logger.record({ level: 'error', module: 'a', message: 'first' });
    logger.record({ level: 'error', module: 'b', message: 'second' });
    logger.record({ level: 'info', module: 'c', message: 'third' });
    await logger.flush();
    const all = await logger.readTail({});
    assert.equal(all.length, 3);
    assert.equal(all[0].message, 'first');
    assert.equal(all[2].message, 'third');
    const errorsOnly = await logger.readTail({ level: 'error' });
    assert.equal(errorsOnly.length, 2);
    const limited = await logger.readTail({ limit: 1 });
    assert.equal(limited.length, 1);
    assert.equal(limited[0].message, 'third');
  });

  it('filters by source', async () => {
    const { logger } = createLogger();
    logger.record({ level: 'warn', module: 'a', message: 'main entry' });
    logger.ingestRenderer([
      {
        id: '1',
        timestamp: new Date().toISOString(),
        level: 'warn',
        module: 'ui',
        message: 'fe entry',
        source: 'frontend',
      },
    ]);
    await logger.flush();
    const mainOnly = await logger.readTail({ sources: ['main'] });
    assert.equal(mainOnly.length, 1);
    assert.equal(mainOnly[0].message, 'main entry');
  });
});

describe('diagLogger budgets', () => {
  it('stops writing past the daily byte budget, records a marker, and serves overflow from memory', async () => {
    const { logger } = createLogger({ maxFileBytes: 400 });
    for (let i = 0; i < 10; i++) {
      logger.record({
        level: 'error',
        module: 'm',
        message: `error number ${i} with some length to it`,
      });
    }
    await logger.flush();
    const tail = await logger.readTail({});
    assert.ok(
      tail.some((e) => e.message.includes('budget reached')),
      'marker entry present',
    );
    assert.ok(logger.stats().saturated);
    // Entries beyond saturation still readable from the memory ring
    assert.ok(logger.stats().memoryRing > 0);
    const messages = tail.map((e) => e.message);
    assert.ok(messages.includes('error number 9 with some length to it'));
  });

  it('degrades to the memory ring when disk writes fail', async () => {
    const { logger, fsImpl } = createLogger({ fsOverrides: { failAppend: true } });
    logger.record({ level: 'error', module: 'm', message: 'no disk' });
    await logger.flush();
    assert.ok(logger.stats().degraded);
    assert.ok(fsImpl.files.size === 0);
    const tail = await logger.readTail({});
    assert.equal(tail.length, 1);
    assert.equal(tail[0].message, 'no disk');
  });

  it('deletes expired day files and enforces the total byte budget on init', async () => {
    const todayMs = 1_700_000_000_000;
    const { logger, fsImpl } = createLogger({
      clockMs: todayMs,
      maxFiles: 3,
      maxTotalBytes: 10,
    });
    const dir = path.dirname(dayFile(todayMs));
    const dayFor = (offsetDays) => {
      const d = new Date(todayMs - offsetDays * 86_400_000);
      return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
    };
    fsImpl.files.set(
      path.join(dir, `diagnostics-${dayFor(1)}.jsonl`),
      '{"timestamp":"x"}\n'.repeat(3),
    );
    fsImpl.files.set(path.join(dir, `diagnostics-${dayFor(5)}.jsonl`), '{"timestamp":"old"}\n');
    logger.record({ level: 'error', module: 'm', message: 'boot' });
    await logger.flush();
    assert.equal(
      fsImpl.files.has(path.join(dir, `diagnostics-${dayFor(5)}.jsonl`)),
      false,
      'expired file removed',
    );
    // Total budget (10 bytes) forces removal of the other day files too
    assert.equal(
      fsImpl.files.has(path.join(dir, `diagnostics-${dayFor(1)}.jsonl`)),
      false,
      'over-budget file removed',
    );
  });
});

describe('diagLogger async batching and flushSync', () => {
  it('coalesces a full ingestRenderer batch and same-tick record calls into one async appendFile', async () => {
    const { logger, fsImpl } = createLogger();
    const batch = Array.from({ length: 50 }, (_, i) => ({
      id: `r-${i}`,
      timestamp: new Date(1_700_000_000_000 + i).toISOString(),
      level: 'info',
      module: 'ui',
      message: `renderer-${i}`,
      source: 'frontend',
    }));
    logger.ingestRenderer(batch);
    logger.record({ level: 'error', module: 'main', message: 'same-tick-err-1' });
    logger.record({ level: 'error', module: 'main', message: 'same-tick-err-2' });
    await logger.flush();

    assert.equal(
      fsImpl.counters.syncAppendCalls,
      0,
      'no sync appends during normal async operation',
    );
    assert.equal(
      fsImpl.counters.appendCalls,
      1,
      'all 52 entries coalesced into a single appendFile',
    );
    const lines = await readLines(fsImpl, dayFile(1_700_000_000_000));
    assert.equal(lines.length, 52);
    assert.equal(lines[0].message, 'renderer-0');
    assert.equal(lines[51].message, 'same-tick-err-2');
  });

  it('flushSync synchronously drains pending aggregations and queued entries for will-quit', async () => {
    const { logger, fsImpl } = createLogger();
    logger.record({ level: 'info', module: 'm', message: 'held-in-aggregation' });
    logger.record({ level: 'error', module: 'm', message: 'queued-error' });
    logger.ingestRenderer([
      {
        id: 'fe-1',
        timestamp: new Date(1_700_000_000_000).toISOString(),
        level: 'warn',
        module: 'ui',
        message: 'queued-frontend',
        source: 'frontend',
      },
    ]);

    // Synchronous drain without awaiting flush()
    logger.flushSync();

    assert.equal(
      fsImpl.counters.syncAppendCalls,
      1,
      'queued and aggregated entries flushed in one appendFileSync',
    );
    const lines = await readLines(fsImpl, dayFile(1_700_000_000_000));
    const messages = lines.map((l) => l.message);
    assert.deepEqual(messages.sort(), ['held-in-aggregation', 'queued-error', 'queued-frontend']);
  });

  it('degrades to memoryRing on async appendFile failure without rejecting flush or losing entries', async () => {
    const { logger, fsImpl, state } = createLogger({ fsOverrides: { failAsyncAppend: true } });
    logger.ingestRenderer([
      {
        id: '1',
        timestamp: new Date(1_700_000_000_000).toISOString(),
        level: 'info',
        module: 'ui',
        message: 'first-failed',
        source: 'frontend',
      },
      {
        id: '2',
        timestamp: new Date(1_700_000_000_001).toISOString(),
        level: 'info',
        module: 'ui',
        message: 'second-failed',
        source: 'frontend',
      },
    ]);
    await assert.doesNotReject(() => logger.flush());
    assert.equal(logger.stats().degraded, true);
    assert.equal(fsImpl.files.size, 0);

    // Subsequent entries also go straight to memoryRing without touching disk.
    state.nowMs += 2;
    logger.record({ level: 'error', module: 'm', message: 'after-degraded' });
    await assert.doesNotReject(() => logger.flush());
    const tail = await logger.readTail({});
    assert.deepEqual(
      tail.map((e) => e.message),
      ['first-failed', 'second-failed', 'after-degraded'],
    );
  });

  it('readTail awaits pending queued writes before reading disk', async () => {
    const { logger } = createLogger();
    logger.ingestRenderer([
      {
        id: '1',
        timestamp: new Date(1_700_000_000_000).toISOString(),
        level: 'info',
        module: 'ui',
        message: 'auto-drained',
        source: 'frontend',
      },
    ]);
    // Do not call logger.flush() explicitly; readTail must wait for the queued write.
    const tail = await logger.readTail({});
    assert.equal(tail.length, 1);
    assert.equal(tail[0].message, 'auto-drained');
  });

  it('flushSync initializes synchronously when racing with slow promises.mkdir', async () => {
    const { logger, fsImpl } = createLogger();
    let resolveMkdir;
    const mkdirStarted = new Promise((resolve) => {
      const origMkdir = fsImpl.promises.mkdir.bind(fsImpl.promises);
      fsImpl.promises.mkdir = async (p, opts) => {
        resolve();
        await new Promise((r) => {
          resolveMkdir = r;
        });
        return origMkdir(p, opts);
      };
    });

    logger.record({ level: 'error', module: 'm', message: 'during-slow-mkdir' });
    await mkdirStarted;

    // flushSync runs while promises.mkdir is still pending; must call mkdirSync and write to disk.
    logger.flushSync();
    assert.equal(fsImpl.counters.mkdirSyncCalls, 1);
    assert.equal(fsImpl.counters.syncAppendCalls, 1);
    assert.equal(logger.stats().degraded, false);

    const fp = dayFile(1_700_000_000_000);
    const sizeAfterSync = fsImpl.statSync(fp).size;
    assert.equal(logger.stats().currentFileSize, sizeAfterSync);

    resolveMkdir();
    await logger.flush();
    assert.equal(
      logger.stats().currentFileSize,
      sizeAfterSync,
      'async init must not clobber sync-initialized file size',
    );
    const lines = await readLines(fsImpl, fp);
    assert.deepEqual(
      lines.map((l) => l.message),
      ['during-slow-mkdir'],
    );
  });

  it('flushSync drains unsubmitted entries when racing with slow promises.readdir during day rotation', async () => {
    const day1Ms = 1_700_000_000_000;
    const day2Ms = day1Ms + 86_400_000;
    const { logger, fsImpl, state } = createLogger({ clockMs: day1Ms });

    logger.record({ level: 'error', module: 'm', message: 'day1-entry' });
    await logger.flush();

    let resolveReaddir;
    const readdirStarted = new Promise((resolve) => {
      const origReaddir = fsImpl.promises.readdir.bind(fsImpl.promises);
      fsImpl.promises.readdir = async (dir) => {
        resolve();
        await new Promise((r) => {
          resolveReaddir = r;
        });
        return origReaddir(dir);
      };
    });

    state.nowMs = day2Ms;
    logger.record({ level: 'error', module: 'm', message: 'day2 during rotation' });
    logger.record({ level: 'info', module: 'm', message: 'day2 held agg' });
    await readdirStarted;

    // flushSync fires while rotateToDayAsync is suspended on cleanupExpired/readdir.
    logger.flushSync();
    const day2LinesAfterSync = await readLines(fsImpl, dayFile(day2Ms));
    assert.deepEqual(
      day2LinesAfterSync.map((l) => l.message),
      ['day2 during rotation', 'day2 held agg'],
    );

    resolveReaddir();
    await logger.flush();
    const day2LinesAfterFlush = await readLines(fsImpl, dayFile(day2Ms));
    assert.equal(day2LinesAfterFlush.length, 2, 'already-flushed entries are not duplicated');
  });
});

describe('diagLogger reverse-chunk readTail', () => {
  it('preserves multi-byte UTF-8 characters split across reverse-read chunk boundaries', async () => {
    const { logger } = createLogger({ tailChunkBytes: 37 });
    const messages = [
      '前缀-你好世界-🚀🎉🔥-alpha',
      'middle-中文日志条目-🧪✨-beta',
      'trailing-日本語テスト-🌟💡-gamma',
      'final-한국어-🚀-delta',
    ];
    messages.forEach((message, idx) => {
      logger.record({
        level: 'error',
        module: 'utf8',
        message,
        timestamp: new Date(1_700_000_000_000 + idx * 1000).toISOString(),
      });
    });
    await logger.flush();

    const tail = await logger.readTail({});
    assert.deepEqual(
      tail.map((e) => e.message),
      messages,
    );
    for (const entry of tail) {
      assert.equal(entry.message.includes('\uFFFD'), false, 'no UTF-8 replacement characters');
    }
  });

  it('skips torn JSON lines and stops reading early once limit is satisfied', async () => {
    const todayMs = 1_700_000_000_000;
    const { logger, fsImpl } = createLogger({ clockMs: todayMs, tailChunkBytes: 256 });
    const fp = dayFile(todayMs);
    const rows = [];
    for (let i = 0; i < 60; i++) {
      rows.push(
        JSON.stringify({
          id: `e-${i}`,
          timestamp: new Date(todayMs + i * 1000).toISOString(),
          level: 'info',
          source: 'main',
          module: 'm',
          message: `entry-${i}-` + 'x'.repeat(40),
          sessionId: 'session-fixed',
        }),
      );
    }
    // Insert a torn middle line and a torn trailing line without newline
    rows.splice(58, 0, '{"id":"corrupt-mid","timestamp":');
    rows.push('{"id":"corrupt-eof","message":"unterminated');
    fsImpl.files.set(fp, rows.join('\n'));

    const tail = await logger.readTail({ limit: 3 });
    assert.deepEqual(
      tail.map((e) => e.id),
      ['e-57', 'e-58', 'e-59'],
    );
    assert.ok(
      fsImpl.counters.readCalls <= 4,
      `expected bounded reverse reads, got ${fsImpl.counters.readCalls}`,
    );
  });

  it('falls back to fsImpl.promises.readFile when promises.open is absent', async () => {
    const { logger, fsImpl } = createLogger({ fsOverrides: { omitOpen: true } });
    logger.record({ level: 'error', module: 'm', message: 'fallback-one' });
    logger.record({ level: 'error', module: 'm', message: 'fallback-two' });
    await logger.flush();

    const tail = await logger.readTail({ limit: 2 });
    assert.deepEqual(
      tail.map((e) => e.message),
      ['fallback-one', 'fallback-two'],
    );
    assert.ok(fsImpl.counters.readFileCalls >= 1, 'used promises.readFile fallback');
  });

  it('readLinesReverse handles empty files and single-line files without trailing newline', async () => {
    const fsImpl = createFakeFs();
    fsImpl.files.set('/tmp/empty.log', '');
    fsImpl.files.set('/tmp/single.log', '{"ok":true}');

    const emptyLines = [];
    await readLinesReverse(
      '/tmp/empty.log',
      (l) => {
        emptyLines.push(l);
      },
      { fsImpl, chunkSize: 8 },
    );
    assert.deepEqual(emptyLines, []);

    const singleLines = [];
    await readLinesReverse(
      '/tmp/single.log',
      (l) => {
        singleLines.push(l);
      },
      { fsImpl, chunkSize: 4 },
    );
    assert.deepEqual(singleLines, ['{"ok":true}']);

    const fractionalLines = [];
    await readLinesReverse(
      '/tmp/single.log',
      (l) => {
        fractionalLines.push(l);
      },
      { fsImpl, chunkSize: 0.5 },
    );
    assert.deepEqual(fractionalLines, ['{"ok":true}']);
  });
});

describe('diagLogger.clear', () => {
  it('waits for pending writes, clears memory ring and disk files, and allows subsequent writes', async () => {
    const { logger, fsImpl } = createLogger();
    logger.record({ level: 'error', module: 'main', message: 'before-clear-1' });
    logger.record({ level: 'info', module: 'main', message: 'before-clear-agg' });
    await logger.flush();

    const beforeTail = await logger.readTail({});
    assert.equal(beforeTail.length, 2);

    // Enqueue another entry and clear immediately without explicit flush.
    logger.record({ level: 'error', module: 'main', message: 'queued-before-clear' });
    await logger.clear();

    const afterClearTail = await logger.readTail({});
    assert.deepEqual(afterClearTail, []);
    const remainingJsonl = Array.from(fsImpl.files.keys()).filter((k) => k.endsWith('.jsonl'));
    assert.deepEqual(remainingJsonl, []);

    // Recording after clear works normally.
    logger.record({ level: 'error', module: 'main', message: 'after-clear-1' });
    await logger.flush();
    const afterWriteTail = await logger.readTail({});
    assert.deepEqual(
      afterWriteTail.map((e) => e.message),
      ['after-clear-1'],
    );
  });

  it('skips directories matching FILENAME_RE instead of failing with EISDIR', async () => {
    const { logger, fsImpl } = createLogger();
    const removed = [];
    const origLstat = fsImpl.promises.lstat;
    const origRm = fsImpl.promises.rm;
    const fakeDirPath = path.join(
      '/tmp/user-data/logs/diagnostics',
      'diagnostics-2026-08-25.jsonl',
    );
    fsImpl.files.set(fakeDirPath, '');
    fsImpl.promises.lstat = async (targetPath) => {
      if (String(targetPath) === fakeDirPath) {
        return { isFile: () => false, isSymbolicLink: () => false };
      }
      return origLstat
        ? origLstat.call(fsImpl.promises, targetPath)
        : { isFile: () => true, isSymbolicLink: () => false };
    };
    fsImpl.promises.rm = async (targetPath, opts) => {
      removed.push(String(targetPath));
      if (origRm) return origRm.call(fsImpl.promises, targetPath, opts);
      fsImpl.files.delete(targetPath);
    };

    await logger.clear();
    assert.equal(
      removed.some((p) => p === fakeDirPath),
      false,
    );
  });
});

describe('fitBundleSize', () => {
  const { fitBundleSize } = require('./diagBundle');

  function makeBundle(counts, payloadSize = 200) {
    const pad = 'x'.repeat(payloadSize);
    const makeList = (prefix, count, offsetMs) =>
      Array.from({ length: count }, (_, i) => ({
        id: `${prefix}-${i}`,
        timestamp: new Date(1_700_000_000_000 + offsetMs + i * 1000).toISOString(),
        level: 'info',
        module: prefix,
        message: `${prefix}-msg-${i}-中文-${pad}`,
      }));
    return {
      format: 'github-stars-manager-logs-v2',
      exportDate: '2026-01-01T00:00:00.000Z',
      appVersion: '0.9.5',
      sessionId: 'sess-1',
      environment: { os: 'linux' },
      sanitizationNote: 'masked',
      frontendLogs: makeList('fe', counts.fe, 0),
      backendLogs: makeList('be', counts.be, 100),
      sources: {
        main: makeList('main', counts.main, 200),
        network: makeList('net', counts.net, 300),
        plugins: makeList('plug', counts.plug, 400),
      },
    };
  }

  it('returns the original bundle and serialized string on the under-budget fast path', () => {
    const bundle = makeBundle({ fe: 2, be: 2, main: 2, net: 2, plug: 2 }, 20);
    const result = fitBundleSize(bundle, 5 * 1024 * 1024);
    assert.ok(result);
    assert.equal(result.bundle.truncated, undefined);
    assert.equal(result.serialized, JSON.stringify(bundle, null, 2));
  });

  it('truncates oldest entries across all 5 sources to fit budget with multi-byte UTF-8', () => {
    const bundle = makeBundle({ fe: 15, be: 15, main: 15, net: 15, plug: 15 }, 300);
    const maxBytes = 8 * 1024;
    const result = fitBundleSize(bundle, maxBytes);
    assert.ok(result);
    assert.equal(result.bundle.truncated, true);
    assert.ok(Buffer.byteLength(result.serialized, 'utf8') <= maxBytes);
    assert.equal(result.serialized, JSON.stringify(result.bundle, null, 2));
  });

  it('returns null when even metadata-only shell exceeds maxBytes', () => {
    const bundle = makeBundle({ fe: 1, be: 0, main: 0, net: 0, plug: 0 }, 20);
    const result = fitBundleSize(bundle, 64);
    assert.equal(result, null);
  });

  it('handles missing bundle.sources without throwing', () => {
    const bundle = {
      format: 'github-stars-manager-logs-v2',
      frontendLogs: [{ id: 'f1', timestamp: '2026-01-01T00:00:00.000Z', message: 'x'.repeat(200) }],
      backendLogs: [],
    };
    const result = fitBundleSize(bundle, 200);
    assert.ok(result);
    assert.equal(result.bundle.truncated, true);
    assert.deepEqual(result.bundle.frontendLogs, []);
    assert.deepEqual(result.bundle.sources, { main: [], network: [], plugins: [] });
    assert.ok(Buffer.byteLength(result.serialized, 'utf8') <= 200);
  });

  it('handles 8,500-entry large bundle with at most 2 full serializations and fast execution', () => {
    const bundle = makeBundle({ fe: 2000, be: 2000, main: 2000, net: 1000, plug: 1500 }, 1100);
    const origStringify = JSON.stringify;
    let fullBundleStringifies = 0;
    JSON.stringify = function (value, ...rest) {
      if (value && typeof value === 'object' && value.format === 'github-stars-manager-logs-v2') {
        const total =
          (value.frontendLogs?.length || 0) +
          (value.backendLogs?.length || 0) +
          (value.sources?.main?.length || 0) +
          (value.sources?.network?.length || 0) +
          (value.sources?.plugins?.length || 0);
        if (total > 0) fullBundleStringifies += 1;
      }
      return origStringify.call(this, value, ...rest);
    };
    const startMs = Date.now();
    let result;
    try {
      result = fitBundleSize(bundle, 5 * 1024 * 1024);
    } finally {
      JSON.stringify = origStringify;
    }
    const elapsedMs = Date.now() - startMs;

    assert.ok(result);
    assert.equal(result.bundle.truncated, true);
    assert.ok(Buffer.byteLength(result.serialized, 'utf8') <= 5 * 1024 * 1024);
    assert.ok(
      fullBundleStringifies <= 2,
      `expected <= 2 full bundle serializations, got ${fullBundleStringifies}`,
    );
    assert.ok(elapsedMs < 3000, `expected fast truncation, took ${elapsedMs}ms`);
  });
});

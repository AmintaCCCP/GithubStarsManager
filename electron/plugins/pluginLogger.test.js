const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { MAX_LOG_BYTES, createPluginLogger, removePluginLogs } = require('./pluginLogger');

test('redacts tokens and sensitive metadata from plugin logs', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-logs-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const logger = createPluginLogger({ logsRoot: root, pluginId: 'com.example.logger' });

  logger.log('info', 'Authorization: Bearer secret-value', {
    apiKey: 'secret-key',
    nested: { token: 'secret-token', safe: 'visible' },
  });
  await logger.flush();

  const text = fs.readFileSync(path.join(root, 'com.example.logger.log'), 'utf8');
  assert.equal(text.includes('secret-value'), false);
  assert.equal(text.includes('secret-key'), false);
  assert.equal(text.includes('secret-token'), false);
  assert.equal(text.includes('visible'), true);
});

test('removePluginLogs deletes the current and rotated log files', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-logs-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const logger = createPluginLogger({ logsRoot: root, pluginId: 'com.example.logger' });
  logger.log('info', 'keep', {});
  await logger.flush();
  fs.writeFileSync(path.join(root, 'com.example.logger.log.1'), 'rotated');

  assert.equal(removePluginLogs({ logsRoot: root, pluginId: 'com.example.logger' }), true);
  assert.equal(fs.existsSync(path.join(root, 'com.example.logger.log')), false);
  assert.equal(fs.existsSync(path.join(root, 'com.example.logger.log.1')), false);
  assert.equal(removePluginLogs({ logsRoot: root, pluginId: 'com.example.logger' }), true);
});

test('executes zero synchronous fs calls and coalesces rapid bursts into a single async appendFile', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-logs-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const logPath = path.join(root, 'com.example.burst.log');

  const syncCalls = [];
  const syncOriginals = {
    mkdirSync: fs.mkdirSync,
    statSync: fs.statSync,
    unlinkSync: fs.unlinkSync,
    renameSync: fs.renameSync,
    appendFileSync: fs.appendFileSync,
  };
  for (const name of Object.keys(syncOriginals)) {
    fs[name] = function (...args) {
      syncCalls.push(name);
      return syncOriginals[name].apply(this, args);
    };
  }
  const originalAppendFile = fs.promises.appendFile;
  const appendCalls = [];
  fs.promises.appendFile = async function (target, data, options) {
    if (target === logPath) appendCalls.push({ options, bytes: Buffer.byteLength(data, 'utf8') });
    return originalAppendFile.apply(this, arguments);
  };
  t.after(() => {
    for (const [name, fn] of Object.entries(syncOriginals)) fs[name] = fn;
    fs.promises.appendFile = originalAppendFile;
  });

  const logger = createPluginLogger({ logsRoot: root, pluginId: 'com.example.burst' });
  for (let i = 0; i < 50; i += 1) {
    logger.log('info', `burst-${i}`, { index: i });
  }
  await logger.flush();

  assert.deepEqual(syncCalls, []);
  assert.equal(appendCalls.length, 1);
  assert.equal(appendCalls[0].options?.mode, 0o600);

  const lines = fs
    .readFileSync(logPath, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(lines.length, 50);
  assert.equal(lines[0].message, 'burst-0');
  assert.equal(lines[49].message, 'burst-49');
  assert.deepEqual(lines[49].metadata, { index: 49 });
});

test('rotates asynchronously at MAX_LOG_BYTES without dropping queued entries', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-logs-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const logPath = path.join(root, 'com.example.rotate.log');
  const rotatedPath = `${logPath}.1`;

  // Pre-seed the log file close to MAX_LOG_BYTES to verify lazy async stat + rotation.
  const seedLine = `${JSON.stringify({ at: '2026-01-01T00:00:00.000Z', level: 'info', message: 'seed' })}\n`;
  const seedPad = 'x'.repeat(MAX_LOG_BYTES - Buffer.byteLength(seedLine, 'utf8') - 120);
  fs.writeFileSync(logPath, `${seedPad}\n`, { encoding: 'utf8', mode: 0o600 });

  const logger = createPluginLogger({ logsRoot: root, pluginId: 'com.example.rotate' });
  logger.log('info', 'before-rotation-fits');
  logger.log('warning', 'triggers-rotation-payload-' + 'a'.repeat(200));
  logger.log('error', 'after-rotation-entry');
  await logger.flush();

  assert.equal(fs.existsSync(rotatedPath), true);
  assert.equal(fs.existsSync(logPath), true);
  const rotatedContent = fs.readFileSync(rotatedPath, 'utf8');
  const activeLines = fs
    .readFileSync(logPath, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));

  assert.equal(rotatedContent.includes('before-rotation-fits'), true);
  assert.equal(Buffer.byteLength(rotatedContent, 'utf8') <= MAX_LOG_BYTES, true);
  assert.deepEqual(
    activeLines.map((entry) => entry.level),
    ['warning', 'error'],
  );
  assert.equal(activeLines[0].message.startsWith('triggers-rotation-payload-'), true);
  assert.equal(activeLines[1].message, 'after-rotation-entry');
});

test('flush resolves cleanly when idle and flushSync drains queued entries racing with slow mkdir', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-logs-'));
  const nestedRoot = path.join(root, 'nested');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const logPath = path.join(nestedRoot, 'com.example.sync.log');

  const idleLogger = createPluginLogger({ logsRoot: nestedRoot, pluginId: 'com.example.idle' });
  await idleLogger.flush();
  assert.equal(fs.existsSync(nestedRoot), false);

  let releaseMkdir;
  let mkdirCalled;
  const mkdirStarted = new Promise((resolve) => {
    mkdirCalled = resolve;
  });
  const originalMkdir = fs.promises.mkdir;
  fs.promises.mkdir = async function (target) {
    if (target === nestedRoot) {
      mkdirCalled();
      await new Promise((resolve) => {
        releaseMkdir = resolve;
      });
    }
    return originalMkdir.apply(this, arguments);
  };
  t.after(() => {
    fs.promises.mkdir = originalMkdir;
  });

  const logger = createPluginLogger({ logsRoot: nestedRoot, pluginId: 'com.example.sync' });
  logger.log('info', 'sync-drained-1');
  logger.log('info', 'sync-drained-2');
  await mkdirStarted;

  logger.flushSync();
  const afterSync = fs
    .readFileSync(logPath, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    afterSync.map((entry) => entry.message),
    ['sync-drained-1', 'sync-drained-2'],
  );

  releaseMkdir();
  await logger.flush();
  const afterFlush = fs
    .readFileSync(logPath, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(afterFlush.length, 2);
});

test('never throws or rejects flush when disk operations fail', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-logs-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const logPath = path.join(root, 'com.example.diskfail.log');

  const originalAppendFile = fs.promises.appendFile;
  fs.promises.appendFile = async function (target) {
    if (target === logPath) {
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    }
    return originalAppendFile.apply(this, arguments);
  };
  t.after(() => {
    fs.promises.appendFile = originalAppendFile;
  });

  const logger = createPluginLogger({ logsRoot: root, pluginId: 'com.example.diskfail' });
  assert.doesNotThrow(() => logger.log('error', 'cannot write'));
  await assert.doesNotReject(() => logger.flush());
});

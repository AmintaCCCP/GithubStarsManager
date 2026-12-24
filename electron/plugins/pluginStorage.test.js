const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  MAX_PLUGIN_STORAGE_BYTES,
  MAX_STORAGE_VALUE_BYTES,
  createPluginStorage,
  removePluginStorage,
} = require('./pluginStorage');

test('isolates JSON storage by plugin id and returns cloned values', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-data-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const first = createPluginStorage({ dataRoot: root, pluginId: 'com.example.first' });
  const second = createPluginStorage({ dataRoot: root, pluginId: 'com.example.second' });
  const value = { tags: ['one'] };

  await first.set('settings', value);
  value.tags.push('mutated');
  const stored = await first.get('settings');
  stored.tags.push('local-only');

  assert.deepEqual(await first.get('settings'), { tags: ['one'] });
  assert.equal(await second.get('settings'), null);
  assert.equal(await first.delete('settings'), true);
  assert.equal(await first.delete('settings'), false);
  assert.equal(await first.get('settings'), null);
});

test('rejects invalid keys, non-JSON values, and oversized values', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-data-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const storage = createPluginStorage({ dataRoot: root, pluginId: 'com.example.quota' });

  await assert.rejects(() => storage.set('', true), { code: 'PLUGIN_STORAGE_KEY_INVALID' });
  await assert.rejects(() => storage.set('__proto__', { polluted: true }), {
    code: 'PLUGIN_STORAGE_KEY_INVALID',
  });
  await assert.rejects(() => storage.set('constructor', true), {
    code: 'PLUGIN_STORAGE_KEY_INVALID',
  });
  await assert.rejects(() => storage.set('undef', undefined), {
    code: 'PLUGIN_STORAGE_VALUE_INVALID',
  });
  await assert.rejects(() => storage.set('fn', () => {}), { code: 'PLUGIN_STORAGE_VALUE_INVALID' });
  await assert.rejects(
    () =>
      storage.set(
        'cyclic',
        (() => {
          const value = {};
          value.self = value;
          return value;
        })(),
      ),
    { code: 'PLUGIN_STORAGE_VALUE_INVALID' },
  );
  await assert.rejects(() => storage.set('large', 'x'.repeat(MAX_STORAGE_VALUE_BYTES + 1)), {
    code: 'PLUGIN_STORAGE_VALUE_TOO_LARGE',
  });
});

test('round-trips own properties without inheriting Object.prototype keys', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-data-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const storage = createPluginStorage({ dataRoot: root, pluginId: 'com.example.proto' });

  assert.equal(await storage.get('toString'), null);
  await storage.set('toString', 'own-value');
  assert.equal(await storage.get('toString'), 'own-value');
  assert.equal(
    await createPluginStorage({ dataRoot: root, pluginId: 'com.example.proto' }).get('toString'),
    'own-value',
  );
});

test('reports damaged storage instead of overwriting it or caching corrupted state', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-data-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataPath = path.join(root, 'com.example.damaged.json');
  fs.writeFileSync(dataPath, '{damaged');
  const storage = createPluginStorage({ dataRoot: root, pluginId: 'com.example.damaged' });

  const [firstGet, secondGet] = await Promise.allSettled([
    storage.get('settings'),
    storage.get('settings'),
  ]);
  assert.equal(firstGet.status, 'rejected');
  assert.equal(secondGet.status, 'rejected');
  assert.ok(firstGet.reason instanceof SyntaxError);
  assert.ok(secondGet.reason instanceof SyntaxError);

  await assert.rejects(() => storage.set('settings', true), SyntaxError);
  await assert.rejects(() => storage.get('settings'), SyntaxError);
  assert.equal(fs.readFileSync(dataPath, 'utf8'), '{damaged');
});

test('deduplicates concurrent initial loads with a single async readFile call', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-data-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataPath = path.join(root, 'com.example.dedup.json');
  fs.writeFileSync(dataPath, JSON.stringify({ alpha: 1, beta: 2 }));

  const originalReadFile = fs.promises.readFile;
  let readCount = 0;
  fs.promises.readFile = async function (...args) {
    if (args[0] === dataPath) readCount += 1;
    return originalReadFile.apply(this, args);
  };
  t.after(() => {
    fs.promises.readFile = originalReadFile;
  });

  const storage = createPluginStorage({ dataRoot: root, pluginId: 'com.example.dedup' });
  const [a, b, c] = await Promise.all([
    storage.get('alpha'),
    storage.get('beta'),
    storage.get('alpha'),
  ]);
  assert.deepEqual([a, b, c], [1, 2, 1]);
  assert.equal(readCount, 1);

  assert.equal(await storage.get('beta'), 2);
  assert.equal(readCount, 1);
});

test('preserves concurrent set ordering and coalesces queued disk writes', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-data-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataPath = path.join(root, 'com.example.coalesce.json');
  const storage = createPluginStorage({ dataRoot: root, pluginId: 'com.example.coalesce' });

  const originalRename = fs.promises.rename;
  let renameCount = 0;
  fs.promises.rename = async function (...args) {
    if (args[1] === dataPath) renameCount += 1;
    return originalRename.apply(this, args);
  };
  t.after(() => {
    fs.promises.rename = originalRename;
  });

  const operations = [];
  for (let i = 1; i <= 25; i += 1) {
    operations.push(storage.set('counter', i));
    operations.push(storage.set(`key-${i}`, { index: i }));
  }
  await Promise.all(operations);

  assert.equal(await storage.get('counter'), 25);
  assert.deepEqual(await storage.get('key-25'), { index: 25 });
  assert.ok(renameCount < 10, `expected coalesced writes, got ${renameCount}`);

  const reloaded = createPluginStorage({ dataRoot: root, pluginId: 'com.example.coalesce' });
  assert.equal(await reloaded.get('counter'), 25);
  assert.deepEqual(await reloaded.get('key-1'), { index: 1 });
  assert.deepEqual(await reloaded.get('key-25'), { index: 25 });
});

test('rejects writes exceeding the 1 MiB quota without partial mutation', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-data-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const storage = createPluginStorage({ dataRoot: root, pluginId: 'com.example.maxquota' });

  const chunk = 'a'.repeat(60 * 1024);
  const maxChunks = Math.floor((MAX_PLUGIN_STORAGE_BYTES - 1024) / (60 * 1024 + 20));
  for (let i = 0; i < maxChunks; i += 1) {
    await storage.set(`k-${i}`, chunk);
  }
  await storage.set('sentinel', 'intact');

  await assert.rejects(() => storage.set('overflow', chunk), {
    code: 'PLUGIN_STORAGE_QUOTA_EXCEEDED',
  });

  assert.equal(await storage.get('overflow'), null);
  assert.equal(await storage.get('sentinel'), 'intact');

  const reloaded = createPluginStorage({ dataRoot: root, pluginId: 'com.example.maxquota' });
  assert.equal(await reloaded.get('overflow'), null);
  assert.equal(await reloaded.get('sentinel'), 'intact');
});

test('flush resolves cleanly when idle and waits for in-flight writes to settle', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-data-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataPath = path.join(root, 'com.example.flush.json');
  const storage = createPluginStorage({ dataRoot: root, pluginId: 'com.example.flush' });

  await storage.flush();
  assert.equal(fs.existsSync(dataPath), false);

  const pendingSet = storage.set('status', 'flushed');
  await storage.flush();
  await pendingSet;

  assert.deepEqual(JSON.parse(fs.readFileSync(dataPath, 'utf8')), { status: 'flushed' });
});

test('rolls back in-memory mutations when the disk write fails', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-data-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataPath = path.join(root, 'com.example.writefail.json');
  const storage = createPluginStorage({ dataRoot: root, pluginId: 'com.example.writefail' });

  await storage.set('settings', { mode: 'old' });
  await storage.set('remove-me', true);

  const originalRename = fs.promises.rename;
  let failWrites = true;
  fs.promises.rename = async function (source, target) {
    if (failWrites && target === dataPath) {
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    }
    return originalRename.apply(this, arguments);
  };
  t.after(() => {
    fs.promises.rename = originalRename;
  });

  await assert.rejects(() => storage.set('settings', { mode: 'new' }), { code: 'ENOSPC' });
  assert.deepEqual(await storage.get('settings'), { mode: 'old' });
  await assert.rejects(() => storage.delete('remove-me'), { code: 'ENOSPC' });
  assert.equal(await storage.get('remove-me'), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(dataPath, 'utf8')), {
    settings: { mode: 'old' },
    'remove-me': true,
  });
  await storage.flush();

  // A later successful write must not silently persist the rejected mutations.
  failWrites = false;
  await storage.set('other', 1);
  const reloaded = createPluginStorage({ dataRoot: root, pluginId: 'com.example.writefail' });
  assert.deepEqual(await reloaded.get('settings'), { mode: 'old' });
  assert.equal(await reloaded.get('remove-me'), true);
  assert.equal(await reloaded.get('other'), 1);
  assert.deepEqual(await storage.get('settings'), { mode: 'old' });
  assert.equal(await storage.get('remove-me'), true);
});

test('executes zero synchronous fs calls during get, set, and delete', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-data-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const storage = createPluginStorage({ dataRoot: root, pluginId: 'com.example.nosync' });

  const syncCalls = [];
  const originals = {
    readFileSync: fs.readFileSync,
    writeFileSync: fs.writeFileSync,
    renameSync: fs.renameSync,
    mkdirSync: fs.mkdirSync,
  };
  for (const name of Object.keys(originals)) {
    fs[name] = function (...args) {
      syncCalls.push(name);
      return originals[name].apply(this, args);
    };
  }
  t.after(() => {
    for (const [name, fn] of Object.entries(originals)) {
      fs[name] = fn;
    }
  });

  assert.equal(await storage.get('missing'), null);
  await storage.set('alpha', { count: 1 });
  assert.deepEqual(await storage.get('alpha'), { count: 1 });
  assert.equal(await storage.delete('alpha'), true);
  await storage.flush();

  assert.deepEqual(syncCalls, []);
});

test('removePluginStorage deletes the isolated file and leftover temporary files', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-data-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const storage = createPluginStorage({ dataRoot: root, pluginId: 'com.example.removed' });
  await storage.set('settings', { enabled: true });
  const leftover = path.join(root, `com.example.removed.json.${process.pid}.tmp`);
  fs.writeFileSync(leftover, '{}');

  assert.equal(removePluginStorage({ dataRoot: root, pluginId: 'com.example.removed' }), true);
  assert.equal(fs.existsSync(path.join(root, 'com.example.removed.json')), false);
  assert.equal(fs.existsSync(leftover), false);
  assert.equal(removePluginStorage({ dataRoot: root, pluginId: 'com.example.removed' }), true);
});

test('removePluginStorage still deletes leftover temporary files when the data file is missing', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-data-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const leftover = path.join(root, `com.example.orphan.json.${process.pid}.tmp`);
  fs.writeFileSync(leftover, '{}');

  assert.equal(removePluginStorage({ dataRoot: root, pluginId: 'com.example.orphan' }), true);
  assert.equal(fs.existsSync(leftover), false);
});

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { pageCsp, pageUrl, readPageResource } = require('./pluginPage');

test('serves only declared page resources within the page directory', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-page-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'ui'));
  fs.writeFileSync(
    path.join(root, 'ui', 'index.html'),
    '<!doctype html><script src="index.js"></script>',
  );
  fs.writeFileSync(path.join(root, 'ui', 'index.js'), 'document.body.textContent = "safe";');
  fs.writeFileSync(path.join(root, 'worker.js'), 'private worker source');
  const manifest = {
    id: 'com.example.page',
    main: 'worker.js',
    contributes: { pages: [{ id: 'dashboard', title: 'Dashboard', entry: 'ui/index.html' }] },
  };
  const url = pageUrl(manifest.id, 'dashboard');
  assert.equal((await readPageResource(url, root, manifest)).mimeType, 'text/html; charset=utf-8');
  assert.match(
    (await readPageResource(url.replace('index.html', 'index.js'), root, manifest)).body.toString(),
    /safe/,
  );
  assert.equal(
    await readPageResource(
      'plugin-page://com.example.page/dashboard/%2e%2e/worker.js',
      root,
      manifest,
    ),
    null,
  );
  assert.equal(
    await readPageResource('plugin-page://com.example.page/dashboard/worker.js', root, manifest),
    null,
  );
  assert.equal(
    await readPageResource('plugin-page://com.other.page/dashboard/index.html', root, manifest),
    null,
  );
  assert.equal(await readPageResource(`${url}?q=1`, root, manifest), null);
  assert.equal(await readPageResource(`${url}#section`, root, manifest), null);
  assert.match(pageCsp(manifest.id), /connect-src 'none'/);
  assert.match(pageCsp(manifest.id), /script-src plugin-page:\/\/com\.example\.page/);
  assert.doesNotMatch(pageCsp(manifest.id), /unsafe-inline/);
});

test('rejects symlinks that escape the page directory with or without pre-resolved realPageRoot', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-page-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-outside-'));
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });
  fs.mkdirSync(path.join(root, 'ui'));
  fs.writeFileSync(path.join(root, 'ui', 'index.html'), '<!doctype html>');
  fs.writeFileSync(path.join(outside, 'secret.js'), 'console.log("leaked");');
  fs.symlinkSync(path.join(outside, 'secret.js'), path.join(root, 'ui', 'escape.js'));

  const manifest = {
    id: 'com.example.symlink',
    contributes: { pages: [{ id: 'dashboard', title: 'Dashboard', entry: 'ui/index.html' }] },
  };
  const escapeUrl = 'plugin-page://com.example.symlink/dashboard/escape.js';
  assert.equal(await readPageResource(escapeUrl, root, manifest), null);

  const realPageRoot = await fs.promises.realpath(path.join(root, 'ui'));
  assert.equal(await readPageResource(escapeUrl, root, manifest, { realPageRoot }), null);
});

test('uses async fs.promises with zero sync fs calls and skips redundant pageRoot realpath when cached', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-page-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const uiDir = path.join(root, 'ui');
  fs.mkdirSync(uiDir);
  fs.writeFileSync(path.join(uiDir, 'index.html'), '<!doctype html>');
  fs.writeFileSync(path.join(uiDir, 'app.js'), 'console.log("ok");');
  const manifest = {
    id: 'com.example.async',
    contributes: { pages: [{ id: 'dashboard', title: 'Dashboard', entry: 'ui/index.html' }] },
  };
  const realPageRoot = await fs.promises.realpath(uiDir);

  const syncCalls = [];
  const originals = {
    realpathSync: fs.realpathSync,
    statSync: fs.statSync,
    readFileSync: fs.readFileSync,
  };
  for (const name of Object.keys(originals)) {
    fs[name] = function (...args) {
      syncCalls.push(name);
      return originals[name].apply(this, args);
    };
  }
  const realpathTargets = [];
  const originalAsyncRealpath = fs.promises.realpath;
  fs.promises.realpath = async function (target, ...rest) {
    realpathTargets.push(path.resolve(String(target)));
    return originalAsyncRealpath.call(this, target, ...rest);
  };
  t.after(() => {
    for (const [name, fn] of Object.entries(originals)) {
      fs[name] = fn;
    }
    fs.promises.realpath = originalAsyncRealpath;
  });

  const url = pageUrl(manifest.id, 'dashboard');
  const html = await readPageResource(url, root, manifest, { realPageRoot });
  const js = await readPageResource(url.replace('index.html', 'app.js'), root, manifest, {
    realPageRoot,
  });
  assert.equal(html.mimeType, 'text/html; charset=utf-8');
  assert.match(js.body.toString(), /ok/);
  assert.deepEqual(syncCalls, []);
  assert.equal(realpathTargets.includes(path.resolve(uiDir)), false);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { fetch: undiciFetch } = require('undici');
const { createReleaseDownloader } = require('./releaseDownloader');

function makeReadableStream(chunks, delayMs = 0) {
  let index = 0;
  return new ReadableStream({
    async pull(controller) {
      if (index >= chunks.length) {
        controller.close();
        return;
      }
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
      controller.enqueue(chunks[index]);
      index += 1;
    },
  });
}

async function waitForTasks(list, predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const tasks = list();
    if (predicate(tasks)) return tasks;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return list();
}

test('streams release asset to .part then atomically renames and verifies sha256', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-dl-test-'));
  try {
    const payload = Buffer.from('hello-release-binary-payload-12345');
    const expectedSha = crypto.createHash('sha256').update(payload).digest('hex');
    const events = [];

    const downloader = createReleaseDownloader({
      getDefaultDownloadDir: () => tempDir,
      onUpdate: (event) => events.push(event),
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-length': String(payload.length) }),
        body: makeReadableStream([payload.subarray(0, 12), payload.subarray(12)]),
      }),
    });

    const started = await downloader.start({
      url: 'https://github.com/owner/repo/releases/download/v1.0.0/app.dmg',
      fileName: 'app.dmg',
      key: 'asset-1',
    });
    assert.equal(started.success, true);

    // Wait for completion event
    await new Promise((resolve) => setTimeout(resolve, 60));

    const tasks = downloader.list();
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].status, 'completed');
    assert.equal(tasks[0].sha256, expectedSha);
    assert.equal(tasks[0].receivedBytes, payload.length);
    assert.equal(fs.existsSync(tasks[0].filePath), true);
    assert.equal(fs.existsSync(`${tasks[0].filePath}.part`), false);
    assert.deepEqual(fs.readFileSync(tasks[0].filePath), payload);
    assert.ok(
      events.some((list) => Array.isArray(list) && list.some((t) => t.status === 'completed')),
    );
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('cancels active download and cleans up temporary .part file', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-dl-cancel-'));
  try {
    const downloader = createReleaseDownloader({
      getDefaultDownloadDir: () => tempDir,
      fetchImpl: async (_url, { signal }) => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-length': '1024' }),
        body: new ReadableStream({
          pull(controller) {
            return new Promise((resolve, reject) => {
              signal.addEventListener('abort', () => {
                const err = new Error('Aborted');
                err.name = 'AbortError';
                reject(err);
              });
              controller.enqueue(Buffer.from('chunk'));
              setTimeout(resolve, 50);
            });
          },
        }),
      }),
    });

    const started = await downloader.start({
      url: 'https://github.com/owner/repo/releases/download/v1.0.0/large.zip',
      fileName: 'large.zip',
      key: 'asset-cancel',
    });
    assert.equal(started.success, true);
    const canceled = downloader.cancel(started.task.id);
    assert.equal(canceled.success, true);

    await new Promise((resolve) => setTimeout(resolve, 40));

    const [task] = downloader.list();
    assert.equal(task.status, 'canceled');
    assert.equal(fs.existsSync(`${task.filePath}.part`), false);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('retries failed download and reveals completed file in folder', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-dl-retry-'));
  try {
    let attempt = 0;
    const revealedPaths = [];
    const payload = Buffer.from('retry-success-data');

    const downloader = createReleaseDownloader({
      getDefaultDownloadDir: () => tempDir,
      revealItemInFolder: (filePath) => revealedPaths.push(filePath),
      fetchImpl: async () => {
        attempt += 1;
        if (attempt === 1) {
          return { ok: false, status: 503, headers: new Headers(), body: null };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-length': String(payload.length) }),
          body: makeReadableStream([payload]),
        };
      },
    });

    const started = await downloader.start({
      url: 'https://github.com/owner/repo/releases/download/v1.0.0/tool.tar.gz',
      fileName: 'tool.tar.gz',
      key: 'asset-retry',
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(downloader.list()[0].status, 'failed');

    const retried = await downloader.retry(started.task.id);
    assert.equal(retried.success, true);
    await new Promise((resolve) => setTimeout(resolve, 60));

    const [task] = downloader.list();
    assert.equal(task.status, 'completed');

    const revealed = downloader.revealInFolder(task.id);
    assert.equal(revealed.success, true);
    assert.deepEqual(revealedPaths, [task.filePath]);

    // If file is removed from disk, reveal returns FILE_NOT_FOUND
    fs.unlinkSync(task.filePath);
    const missing = downloader.revealInFolder(task.id);
    assert.equal(missing.success, false);
    assert.equal(missing.code, 'FILE_NOT_FOUND');

    const cleared = downloader.clearCompleted();
    assert.equal(cleared.success, true);
    assert.equal(downloader.list().length, 0);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('persists custom download directory, downloads into it, falls back when invalid, and resets to default', async () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-dl-dir-'));
  const defaultDir = path.join(workspace, 'default-downloads');
  const customDir = path.join(workspace, 'custom-downloads');
  const configPath = path.join(workspace, 'release-downloader-config.json');
  fs.mkdirSync(defaultDir, { recursive: true });
  fs.mkdirSync(customDir, { recursive: true });

  try {
    const payload = Buffer.from('custom-dir-release-binary');
    const makeDownloader = () =>
      createReleaseDownloader({
        getDefaultDownloadDir: () => defaultDir,
        configPath,
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          headers: new Headers({ 'content-length': String(payload.length) }),
          body: makeReadableStream([payload]),
        }),
      });

    const downloader1 = makeDownloader();
    assert.deepEqual(downloader1.getDownloadDir(), {
      downloadDir: defaultDir,
      defaultDir,
      isCustom: false,
    });

    // Set custom directory and verify persistence
    const setRes = downloader1.setDownloadDir(customDir);
    assert.equal(setRes.success, true);
    assert.equal(setRes.downloadDir, customDir);
    assert.equal(setRes.isCustom, true);
    assert.equal(JSON.parse(fs.readFileSync(configPath, 'utf8')).customDownloadDir, customDir);

    // New instance reads persisted custom directory and downloads into it
    const downloader2 = makeDownloader();
    assert.equal(downloader2.getDownloadDir().downloadDir, customDir);
    assert.equal(downloader2.getDownloadDir().isCustom, true);

    const started = await downloader2.start({
      url: 'https://github.com/owner/repo/releases/download/v2.0.0/custom.zip',
      fileName: 'custom.zip',
      key: 'asset-custom-dir',
    });
    assert.equal(started.success, true);
    await new Promise((resolve) => setTimeout(resolve, 60));

    const [task] = downloader2.list();
    assert.equal(task.status, 'completed');
    assert.equal(path.dirname(task.filePath), customDir);
    assert.deepEqual(fs.readFileSync(task.filePath), payload);

    // Fallback when persisted config points to a non-directory (regular file)
    const blockingFile = path.join(workspace, 'not-a-directory');
    fs.writeFileSync(blockingFile, 'file-content');
    fs.writeFileSync(configPath, JSON.stringify({ customDownloadDir: blockingFile }), 'utf8');

    const downloader3 = makeDownloader();
    assert.deepEqual(downloader3.getDownloadDir(), {
      downloadDir: defaultDir,
      defaultDir,
      isCustom: false,
    });

    // Rejects setting a non-directory path
    const invalidRes = downloader3.setDownloadDir(blockingFile);
    assert.equal(invalidRes.success, false);
    assert.match(invalidRes.error, /not writable|cannot be created/i);

    // Reset clears custom directory
    downloader3.setDownloadDir(customDir);
    const resetRes = downloader3.resetDownloadDir();
    assert.equal(resetRes.success, true);
    assert.equal(resetRes.downloadDir, defaultDir);
    assert.equal(resetRes.isCustom, false);
    assert.equal(JSON.parse(fs.readFileSync(configPath, 'utf8')).customDownloadDir, '');
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test('retry falls back to default downloads directory when original custom directory becomes invalid', async () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-dl-retry-fallback-'));
  const defaultDir = path.join(workspace, 'default-downloads');
  const customDir = path.join(workspace, 'custom-downloads');
  const configPath = path.join(workspace, 'release-downloader-config.json');
  fs.mkdirSync(defaultDir, { recursive: true });
  fs.mkdirSync(customDir, { recursive: true });

  try {
    let attempt = 0;
    const payload = Buffer.from('retry-fallback-release-binary');
    const downloader = createReleaseDownloader({
      getDefaultDownloadDir: () => defaultDir,
      configPath,
      fetchImpl: async () => {
        attempt += 1;
        if (attempt === 1) {
          return { ok: false, status: 503, headers: new Headers(), body: null };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-length': String(payload.length) }),
          body: makeReadableStream([payload]),
        };
      },
    });

    const setRes = downloader.setDownloadDir(customDir);
    assert.equal(setRes.success, true);

    const started = await downloader.start({
      url: 'https://github.com/owner/repo/releases/download/v2.1.0/app.tar.gz',
      fileName: 'app.tar.gz',
      key: 'asset-retry-fallback',
    });
    assert.equal(started.success, true);
    assert.equal(path.dirname(started.task.filePath), customDir);

    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(downloader.list()[0].status, 'failed');

    // Invalidate custom directory by replacing it with a regular file
    fs.rmSync(customDir, { recursive: true, force: true });
    fs.writeFileSync(customDir, 'blocking-file');

    const retried = downloader.retry(started.task.id);
    assert.equal(retried.success, true);
    assert.equal(path.dirname(retried.task.filePath), defaultDir);

    await new Promise((resolve) => setTimeout(resolve, 60));

    const [task] = downloader.list();
    assert.equal(task.status, 'completed');
    assert.equal(path.dirname(task.filePath), defaultDir);
    assert.equal(fs.existsSync(task.filePath), true);
    assert.deepEqual(fs.readFileSync(task.filePath), payload);
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test('rolls back in-memory customDownloadDir when config persistence fails', () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-dl-rollback-'));
  const defaultDir = path.join(workspace, 'default-downloads');
  const customDir = path.join(workspace, 'custom-downloads');
  const unwritableConfigPath = path.join(workspace, 'config-as-dir');
  fs.mkdirSync(defaultDir, { recursive: true });
  fs.mkdirSync(customDir, { recursive: true });
  // Creating a directory at configPath causes writeFileSync to throw EISDIR
  fs.mkdirSync(unwritableConfigPath, { recursive: true });

  try {
    const downloader = createReleaseDownloader({
      getDefaultDownloadDir: () => defaultDir,
      configPath: unwritableConfigPath,
    });

    const setRes = downloader.setDownloadDir(customDir);
    assert.equal(setRes.success, false);
    assert.equal(setRes.isCustom, false);
    assert.equal(setRes.downloadDir, defaultDir);
    assert.deepEqual(downloader.getDownloadDir(), {
      downloadDir: defaultDir,
      defaultDir,
      isCustom: false,
    });

    // Also verify resetDownloadDir rolls back to previous custom directory on persistence failure
    const writableConfigPath = path.join(workspace, 'writable-config.json');
    const downloader2 = createReleaseDownloader({
      getDefaultDownloadDir: () => defaultDir,
      configPath: writableConfigPath,
    });
    assert.equal(downloader2.setDownloadDir(customDir).success, true);

    fs.rmSync(writableConfigPath, { force: true });
    fs.mkdirSync(writableConfigPath, { recursive: true });

    const resetRes = downloader2.resetDownloadDir();
    assert.equal(resetRes.success, false);
    assert.equal(resetRes.isCustom, true);
    assert.equal(resetRes.downloadDir, customDir);
    assert.deepEqual(downloader2.getDownloadDir(), {
      downloadDir: customDir,
      defaultDir,
      isCustom: true,
    });
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test('getDownloadDir does not recreate a deleted custom directory and setDownloadDir rejects relative or null-byte paths', async () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-dl-readonly-'));
  const defaultDir = path.join(workspace, 'default-downloads');
  const customDir = path.join(workspace, 'custom-downloads');
  const configPath = path.join(workspace, 'release-downloader-config.json');
  fs.mkdirSync(defaultDir, { recursive: true });
  fs.mkdirSync(customDir, { recursive: true });

  try {
    const payload = Buffer.from('fallback-payload');
    const downloader = createReleaseDownloader({
      getDefaultDownloadDir: () => defaultDir,
      configPath,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-length': String(payload.length) }),
        body: makeReadableStream([payload]),
      }),
    });

    assert.equal(downloader.setDownloadDir('relative/path').success, false);
    assert.equal(downloader.setDownloadDir(`${customDir}\0bad`).success, false);

    assert.equal(downloader.setDownloadDir(customDir).success, true);
    fs.rmSync(customDir, { recursive: true, force: true });

    assert.deepEqual(downloader.getDownloadDir(), {
      downloadDir: defaultDir,
      defaultDir,
      isCustom: false,
    });
    assert.equal(fs.existsSync(customDir), false);

    const started = await downloader.start({
      url: 'https://github.com/owner/repo/releases/download/v3.0.0/app.zip',
      fileName: 'app.zip',
      key: 'asset-deleted-custom-dir',
    });
    assert.equal(started.success, true);
    assert.equal(path.dirname(started.task.filePath), defaultDir);
    assert.equal(fs.existsSync(customDir), false);
    await new Promise((resolve) => setTimeout(resolve, 60));
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test('strips Authorization header on cross-origin 302 redirect and blocks non-GitHub auth host or HTTPS->HTTP downgrade', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-dl-auth-'));
  try {
    const payload = Buffer.from('private-release-binary');
    const seenCalls = [];

    const downloader = createReleaseDownloader({
      getDefaultDownloadDir: () => tempDir,
      fetchImpl: async (url, init) => {
        seenCalls.push({ url, headers: { ...(init?.headers || {}) }, redirect: init?.redirect });
        if (seenCalls.length === 1) {
          return {
            ok: false,
            status: 302,
            headers: new Headers({
              location: 'https://objects.githubusercontent.com/private/app.dmg?sig=abc',
            }),
            body: { cancel: async () => {} },
          };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-length': String(payload.length) }),
          body: makeReadableStream([payload]),
        };
      },
    });

    // 1. Non-GitHub host with authToken must be rejected before fetch is called
    const rejected = await downloader.start({
      url: 'https://evil.example.com/steal-token.zip',
      fileName: 'steal-token.zip',
      key: 'asset-evil',
      authToken: 'ghp_super_secret_token',
    });
    assert.equal(rejected.success, false);
    assert.equal(seenCalls.length, 0);

    // 2. Trusted GitHub host redirects to objects.githubusercontent.com -> Authorization stripped on hop 2
    const started = await downloader.start({
      url: 'https://api.github.com/repos/owner/repo/releases/assets/99',
      fileName: 'app.dmg',
      key: 'asset-private',
      authToken: 'ghp_super_secret_token',
    });
    assert.equal(started.success, true);
    await new Promise((resolve) => setTimeout(resolve, 60));

    assert.equal(seenCalls.length, 2);
    assert.equal(seenCalls[0].redirect, 'manual');
    assert.equal(seenCalls[0].headers.Authorization, 'Bearer ghp_super_secret_token');
    assert.equal(seenCalls[1].headers.Authorization, undefined);
    assert.equal(downloader.list()[0].status, 'completed');

    // 3. Authenticated redirect to http:// must be blocked
    const downgradeDownloader = createReleaseDownloader({
      getDefaultDownloadDir: () => tempDir,
      fetchImpl: async () => ({
        ok: false,
        status: 302,
        headers: new Headers({ location: 'http://objects.githubusercontent.com/plain.dmg' }),
        body: { cancel: async () => {} },
      }),
    });
    const downgradeStart = await downgradeDownloader.start({
      url: 'https://api.github.com/repos/owner/repo/releases/assets/100',
      fileName: 'plain.dmg',
      key: 'asset-downgrade',
      authToken: 'ghp_super_secret_token',
    });
    assert.equal(downgradeStart.success, true);
    await new Promise((resolve) => setTimeout(resolve, 60));
    const [downgradeTask] = downgradeDownloader.list();
    assert.equal(downgradeTask.status, 'failed');
    assert.match(downgradeTask.error || '', /HTTPS/i);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('verifies expectedSha256 and marks verified, mismatch, or unverified appropriately', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-dl-sha-'));
  try {
    const payload = Buffer.from('checksum-verified-binary-content');
    const actualSha = crypto.createHash('sha256').update(payload).digest('hex');
    const wrongSha = '0'.repeat(64);

    const downloader = createReleaseDownloader({
      getDefaultDownloadDir: () => tempDir,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-length': String(payload.length) }),
        body: makeReadableStream([payload]),
      }),
    });

    // Verified
    await downloader.start({
      url: 'https://github.com/owner/repo/releases/download/v1/ok.bin',
      fileName: 'ok.bin',
      key: 'k-ok',
      expectedSha256: `sha256:${actualSha.toUpperCase()}`,
    });
    // Mismatch
    await downloader.start({
      url: 'https://github.com/owner/repo/releases/download/v1/bad.bin',
      fileName: 'bad.bin',
      key: 'k-bad',
      expectedSha256: wrongSha,
    });
    // Unverified
    await downloader.start({
      url: 'https://github.com/owner/repo/releases/download/v1/none.bin',
      fileName: 'none.bin',
      key: 'k-none',
    });

    await new Promise((resolve) => setTimeout(resolve, 80));

    const byKey = new Map(downloader.list().map((t) => [t.key, t]));
    const okTask = byKey.get('k-ok');
    assert.equal(okTask.status, 'completed');
    assert.equal(okTask.checksumStatus, 'verified');
    assert.equal(okTask.sha256, actualSha);
    assert.equal(okTask.expectedSha256, actualSha);
    assert.equal(fs.existsSync(okTask.filePath), true);

    const badTask = byKey.get('k-bad');
    assert.equal(badTask.status, 'failed');
    assert.equal(badTask.checksumStatus, 'mismatch');
    assert.equal(badTask.sha256, actualSha);
    assert.equal(badTask.expectedSha256, wrongSha);
    assert.equal(fs.existsSync(badTask.filePath), false);
    assert.equal(fs.existsSync(`${badTask.filePath}.part`), false);

    const noneTask = byKey.get('k-none');
    assert.equal(noneTask.status, 'completed');
    assert.equal(noneTask.checksumStatus, 'unverified');
    assert.equal(noneTask.expectedSha256, null);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('revealInFolder self-heals stale task when downloaded file is deleted from disk', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-dl-heal-'));
  try {
    const payload = Buffer.from('will-be-deleted');
    const broadcasts = [];
    const downloader = createReleaseDownloader({
      getDefaultDownloadDir: () => tempDir,
      onUpdate: (list) => broadcasts.push(list),
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-length': String(payload.length) }),
        body: makeReadableStream([payload]),
      }),
    });

    await downloader.start({
      url: 'https://github.com/owner/repo/releases/download/v1/stale.zip',
      fileName: 'stale.zip',
      key: 'k-stale',
    });
    await new Promise((resolve) => setTimeout(resolve, 60));

    const [task] = downloader.list();
    assert.equal(task.status, 'completed');
    fs.unlinkSync(task.filePath);

    const res = downloader.revealInFolder(task.id);
    assert.equal(res.success, false);
    assert.equal(res.code, 'FILE_NOT_FOUND');
    assert.equal(downloader.list().length, 0);
    assert.deepEqual(broadcasts[broadcasts.length - 1], []);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('revealInFolder does not delete an active download task before its final file exists', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-dl-active-reveal-'));
  let downloader;
  try {
    downloader = createReleaseDownloader({
      getDefaultDownloadDir: () => tempDir,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: new Headers(),
        body: new ReadableStream({
          start() {
            // Keep the download active so only the .part file exists until dispose aborts it.
          },
        }),
      }),
    });

    const started = await downloader.start({
      url: 'https://github.com/owner/repo/releases/download/v1/active.zip',
      fileName: 'active.zip',
      key: 'k-active',
    });
    assert.equal(started.success, true);
    assert.equal(fs.existsSync(started.task.filePath), false);

    const reveal = downloader.revealInFolder(started.task.id);
    assert.equal(reveal.success, false);
    assert.equal(reveal.code, 'FILE_NOT_FOUND');

    const tasks = downloader.list();
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].id, started.task.id);
    assert.equal(tasks[0].status, 'downloading');
  } finally {
    downloader?.dispose();
    await new Promise((resolve) => setTimeout(resolve, 20));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('follows real multi-hop 302 and 307 cross-origin redirects via undici without cancelling redirect', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-dl-real-redirect-'));
  const payload = Buffer.from('real-release-binary-after-302-and-307');
  const expectedSha = crypto.createHash('sha256').update(payload).digest('hex');
  const seenHosts = [];

  const cdnServer = http.createServer((req, res) => {
    seenHosts.push({ host: req.headers.host, url: req.url, auth: req.headers.authorization });
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(payload.length),
    });
    res.end(payload);
  });

  const midServer = http.createServer((req, res) => {
    seenHosts.push({ host: req.headers.host, url: req.url, auth: req.headers.authorization });
    const cdnPort = cdnServer.address().port;
    res.writeHead(307, { Location: `http://127.0.0.1:${cdnPort}/objects/release-asset.zip` });
    res.end();
  });

  const entryServer = http.createServer((req, res) => {
    seenHosts.push({ host: req.headers.host, url: req.url, auth: req.headers.authorization });
    const midPort = midServer.address().port;
    res.writeHead(302, { Location: `http://127.0.0.1:${midPort}/hop-2/release-asset.zip` });
    res.end();
  });

  try {
    await Promise.all([
      new Promise((resolve) => cdnServer.listen(0, '127.0.0.1', resolve)),
      new Promise((resolve) => midServer.listen(0, '127.0.0.1', resolve)),
      new Promise((resolve) => entryServer.listen(0, '127.0.0.1', resolve)),
    ]);
    const entryPort = entryServer.address().port;

    const downloader = createReleaseDownloader({
      getDefaultDownloadDir: () => tempDir,
      fetchImpl: (url, options) => undiciFetch(url, options),
    });

    const started = await downloader.start({
      url: `http://127.0.0.1:${entryPort}/owner/repo/releases/download/v1.0.0/release-asset.zip`,
      fileName: 'release-asset.zip',
      key: 'real-redirect-asset',
      expectedSha256: expectedSha,
    });
    assert.equal(started.success, true);

    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const [current] = downloader.list();
      if (current && current.status !== 'downloading') break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }

    const [task] = downloader.list();
    assert.equal(task.status, 'completed');
    assert.equal(task.error, null);
    assert.equal(task.checksumStatus, 'verified');
    assert.equal(task.sha256, expectedSha);
    assert.equal(seenHosts.length, 3);
    assert.deepEqual(fs.readFileSync(task.filePath), payload);
  } finally {
    entryServer.close();
    midServer.close();
    cdnServer.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('fetchChecksumManifest handles success, HTTP errors, size limit, and timeout', async () => {
  const manifestBody = `${'a'.repeat(64)}  app.dmg\n`;
  const downloader = createReleaseDownloader({
    getDefaultDownloadDir: () => os.tmpdir(),
    fetchImpl: async (url, { signal }) => {
      if (url.includes('ok.sha256')) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-length': String(manifestBody.length) }),
          body: makeReadableStream([Buffer.from(manifestBody)]),
        };
      }
      if (url.includes('too-large.sha256')) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-length': String(600 * 1024) }),
          body: makeReadableStream([Buffer.from('x')]),
        };
      }
      if (url.includes('timeout.sha256')) {
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            const err = new Error('Timed out');
            err.name = 'AbortError';
            reject(err);
          });
        });
      }
      return {
        ok: false,
        status: 404,
        headers: new Headers(),
        body: null,
      };
    },
  });

  const okRes = await downloader.fetchChecksumManifest({
    url: 'https://github.com/owner/repo/releases/download/v1.0.0/ok.sha256',
  });
  assert.equal(okRes.success, true);
  assert.equal(okRes.text, manifestBody);

  const largeRes = await downloader.fetchChecksumManifest({
    url: 'https://github.com/owner/repo/releases/download/v1.0.0/too-large.sha256',
  });
  assert.equal(largeRes.success, false);
  assert.equal(largeRes.code, 'MANIFEST_TOO_LARGE');

  const timeoutRes = await downloader.fetchChecksumManifest({
    url: 'https://github.com/owner/repo/releases/download/v1.0.0/timeout.sha256',
    timeoutMs: 30,
  });
  assert.equal(timeoutRes.success, false);
  assert.equal(timeoutRes.code, 'TIMEOUT');

  const notFoundRes = await downloader.fetchChecksumManifest({
    url: 'https://github.com/owner/repo/releases/download/v1.0.0/missing.sha256',
  });
  assert.equal(notFoundRes.success, false);
  assert.equal(notFoundRes.code, 'HTTP_ERROR');
  assert.equal(notFoundRes.httpStatus, 404);
});

test('persists download history without authToken, marks interrupted tasks, and preserves checksumFetchFailed', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-dl-persist-'));
  const historyPath = path.join(tempDir, 'release-downloads-history.json');
  const secretToken = 'ghp_test_secret_token_never_on_disk';

  try {
    const payload = Buffer.from('persisted-binary-content');
    const downloader1 = createReleaseDownloader({
      getDefaultDownloadDir: () => tempDir,
      historyPath,
      fetchImpl: async (url) => {
        if (url.includes('fail.bin')) {
          return { ok: false, status: 503, headers: new Headers(), body: null };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-length': String(payload.length) }),
          body: makeReadableStream([payload]),
        };
      },
    });

    await downloader1.start({
      url: 'https://github.com/owner/private/releases/download/v1.0.0/app.bin',
      fileName: 'app.bin',
      key: 'priv-1',
      authToken: secretToken,
      checksumFetchFailed: true,
    });
    await downloader1.start({
      url: 'https://github.com/owner/private/releases/download/v1.0.0/fail.bin',
      fileName: 'fail.bin',
      key: 'priv-fail',
      authToken: secretToken,
    });
    await waitForTasks(
      () => downloader1.list(),
      (tasks) =>
        tasks.find((t) => t.key === 'priv-1')?.status === 'completed' &&
        tasks.find((t) => t.key === 'priv-fail')?.status === 'failed',
    );

    const rawDisk = fs.readFileSync(historyPath, 'utf8');
    assert.equal(rawDisk.includes(secretToken), false);

    // Inject a leftover downloading task on disk to simulate crash/kill
    const persisted = JSON.parse(rawDisk);
    persisted.push({
      id: 'dl-leftover',
      key: 'leftover-key',
      url: 'https://github.com/owner/repo/releases/download/v1.0.0/leftover.zip',
      fileName: 'leftover.zip',
      status: 'downloading',
      startedAt: Date.now() - 5000,
      updatedAt: Date.now() - 5000,
    });
    fs.writeFileSync(historyPath, JSON.stringify(persisted), 'utf8');

    const downloader2 = createReleaseDownloader({
      getDefaultDownloadDir: () => tempDir,
      historyPath,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-length': String(payload.length) }),
        body: makeReadableStream([payload]),
      }),
    });

    const restored = downloader2.list();
    const completedTask = restored.find((t) => t.key === 'priv-1');
    const failedTask = restored.find((t) => t.key === 'priv-fail');
    const leftoverTask = restored.find((t) => t.id === 'dl-leftover');

    assert.equal(completedTask.status, 'completed');
    assert.equal(completedTask.checksumStatus, 'fetch_failed');
    assert.equal(failedTask.status, 'failed');
    assert.equal(failedTask.errorCode, 'HTTP_ERROR');
    assert.equal(failedTask.errorMeta.status, 503);
    assert.equal(leftoverTask.status, 'failed');
    assert.equal(leftoverTask.errorCode, 'DOWNLOAD_INTERRUPTED');

    // Retrying a persisted private task without fresh authToken must fail with AUTH_REQUIRED_FOR_RETRY
    const retryWithoutAuth = downloader2.retry(failedTask.id);
    assert.equal(retryWithoutAuth.success, false);
    assert.equal(retryWithoutAuth.code, 'AUTH_REQUIRED_FOR_RETRY');
    assert.equal(retryWithoutAuth.errorCode, 'AUTH_REQUIRED_FOR_RETRY');

    // Supplying fresh authToken succeeds
    const retryWithAuth = downloader2.retry(failedTask.id, { authToken: secretToken });
    assert.equal(retryWithAuth.success, true);
    downloader2.dispose();
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('all error returns include canonical errorCode aligned with renderer formatDesktopDownloadError', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-dl-errcodes-'));
  const fileNotDir = path.join(tempDir, 'regular-file');
  fs.writeFileSync(fileNotDir, 'not-a-directory');

  try {
    const downloader = createReleaseDownloader({
      getDefaultDownloadDir: () => tempDir,
      fetchImpl: async () => ({
        ok: false,
        status: 404,
        headers: new Headers(),
        body: null,
      }),
    });

    const emptyDir = downloader.setDownloadDir('');
    assert.equal(emptyDir.success, false);
    assert.equal(emptyDir.code, 'DIR_PATH_REQUIRED');
    assert.equal(emptyDir.errorCode, 'DOWNLOAD_DIR_INVALID');

    const relativeDir = downloader.setDownloadDir('relative/path');
    assert.equal(relativeDir.success, false);
    assert.equal(relativeDir.code, 'DIR_PATH_INVALID');
    assert.equal(relativeDir.errorCode, 'DOWNLOAD_DIR_INVALID');

    const unwritableDir = downloader.setDownloadDir(fileNotDir);
    assert.equal(unwritableDir.success, false);
    assert.equal(unwritableDir.code, 'DIR_NOT_WRITABLE');
    assert.equal(unwritableDir.errorCode, 'DOWNLOAD_DIR_UNWRITABLE');

    const badUrl = await downloader.start({
      url: 'ftp://example.com/file.zip',
      fileName: 'file.zip',
      key: 'bad-url',
    });
    assert.equal(badUrl.success, false);
    assert.equal(badUrl.code, 'INVALID_URL');
    assert.equal(badUrl.errorCode, 'INVALID_DOWNLOAD_URL');

    const missingCancel = downloader.cancel('nonexistent');
    assert.equal(missingCancel.success, false);
    assert.equal(missingCancel.code, 'TASK_NOT_FOUND');
    assert.equal(missingCancel.errorCode, 'TASK_NOT_FOUND');

    const missingReveal = downloader.revealInFolder('nonexistent');
    assert.equal(missingReveal.success, false);
    assert.equal(missingReveal.code, 'TASK_NOT_FOUND');
    assert.equal(missingReveal.errorCode, 'TASK_NOT_FOUND');

    const manifestHttpErr = await downloader.fetchChecksumManifest({
      url: 'https://github.com/owner/repo/releases/download/v1.0.0/SHA256SUMS',
    });
    assert.equal(manifestHttpErr.success, false);
    assert.equal(manifestHttpErr.code, 'HTTP_ERROR');
    assert.equal(manifestHttpErr.errorCode, 'HTTP_ERROR');
    assert.deepEqual(manifestHttpErr.errorMeta, { status: 404 });

    // Network error in streaming download normalizes to NETWORK_ERROR
    const netErrDownloader = createReleaseDownloader({
      getDefaultDownloadDir: () => tempDir,
      fetchImpl: async () => {
        const err = new Error('socket hang up');
        err.code = 'ECONNRESET';
        throw err;
      },
    });
    await netErrDownloader.start({
      url: 'https://github.com/owner/repo/releases/download/v1.0.0/net.bin',
      fileName: 'net.bin',
      key: 'net-err',
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    const [netTask] = netErrDownloader.list();
    assert.equal(netTask.status, 'failed');
    assert.equal(netTask.errorCode, 'NETWORK_ERROR');

    // Disk full error normalizes to DISK_FULL
    const diskErrDownloader = createReleaseDownloader({
      getDefaultDownloadDir: () => tempDir,
      fetchImpl: async () => {
        const err = new Error('no space left on device');
        err.code = 'ENOSPC';
        throw err;
      },
    });
    await diskErrDownloader.start({
      url: 'https://github.com/owner/repo/releases/download/v1.0.0/disk.bin',
      fileName: 'disk.bin',
      key: 'disk-err',
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    const [diskTask] = diskErrDownloader.list();
    assert.equal(diskTask.status, 'failed');
    assert.equal(diskTask.errorCode, 'DISK_FULL');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('retry refreshes expectedSha256/checksumFetchFailed and updateChecksum verifies or flags mismatch in-place', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-dl-reverify-'));
  const payload = Buffer.from('reverify-payload-bytes');
  const expectedSha = crypto.createHash('sha256').update(payload).digest('hex');
  const wrongSha = 'f'.repeat(64);
  let failFirst = true;

  try {
    const downloader = createReleaseDownloader({
      getDefaultDownloadDir: () => tempDir,
      fetchImpl: async () => {
        if (failFirst) {
          failFirst = false;
          return { ok: false, status: 503, headers: new Headers(), body: null };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-length': String(payload.length) }),
          body: makeReadableStream([payload]),
        };
      },
    });

    const started = await downloader.start({
      url: 'https://github.com/owner/repo/releases/download/v1.0.0/app.bin',
      fileName: 'app.bin',
      key: 'reverify-key',
      checksumFetchFailed: true,
    });
    assert.equal(started.success, true);
    await new Promise((resolve) => setTimeout(resolve, 40));

    // Retry with refreshed expectedSha256 and checksumFetchFailed=false
    const retried = downloader.retry(started.task.id, {
      expectedSha256: expectedSha,
      checksumFetchFailed: false,
    });
    assert.equal(retried.success, true);
    await new Promise((resolve) => setTimeout(resolve, 50));

    const [verifiedTask] = downloader.list();
    assert.equal(verifiedTask.status, 'completed');
    assert.equal(verifiedTask.checksumStatus, 'verified');
    assert.equal(verifiedTask.expectedSha256, expectedSha);

    // Start another download with checksumFetchFailed=true, then updateChecksum in-place
    const second = await downloader.start({
      url: 'https://github.com/owner/repo/releases/download/v1.0.0/app2.bin',
      fileName: 'app2.bin',
      key: 'reverify-key-2',
      checksumFetchFailed: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const beforeReverify = downloader.list().find((t) => t.id === second.task.id);
    assert.equal(beforeReverify.status, 'completed');
    assert.equal(beforeReverify.checksumStatus, 'fetch_failed');

    const verifiedRes = downloader.updateChecksum(second.task.id, {
      expectedSha256: expectedSha,
      checksumFetchFailed: false,
    });
    assert.equal(verifiedRes.success, true);
    assert.equal(verifiedRes.task.checksumStatus, 'verified');

    const mismatchRes = downloader.updateChecksum(second.task.id, {
      expectedSha256: wrongSha,
      checksumFetchFailed: false,
    });
    assert.equal(mismatchRes.success, true);
    assert.equal(mismatchRes.task.checksumStatus, 'mismatch');
    assert.equal(mismatchRes.task.status, 'failed');
    assert.equal(mismatchRes.task.errorCode, 'CHECKSUM_MISMATCH');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

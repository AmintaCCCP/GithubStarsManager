const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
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

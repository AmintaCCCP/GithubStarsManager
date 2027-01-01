'use strict';

const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  createOnnxModelManager,
  normalizeMirrorBaseUrl,
  resolveModelFileUrl,
} = require('./onnxModelManager');

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function gitBlobSha1(buffer) {
  return crypto
    .createHash('sha1')
    .update(`blob ${buffer.byteLength}\0`)
    .update(buffer)
    .digest('hex');
}

function makeCatalogModel(id, files, overrides = {}) {
  return {
    id,
    task: 'embedding',
    hfRepoId: `Xenova/${id}`,
    displayName: id,
    dimensions: 384,
    sizeMB: 1,
    quantization: 'int8',
    languageScope: 'en',
    files,
    ...overrides,
  };
}

describe('electron/onnxModelManager', () => {
  const tempDirs = [];

  function makeRoot() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-onnx-models-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
    }
  });

  it('downloads via configured mirror, verifies SHA-256 via .tmp atomic rename, and deletes cleanly', async () => {
    const modelsRoot = makeRoot();
    const configBody = JSON.stringify({ model_type: 'bert' });
    const onnxBody = 'fake-onnx-weights-payload';
    const progressEvents = [];
    const requestedUrls = [];

    const catalog = [
      {
        id: 'test-embed-int8',
        task: 'embedding',
        hfRepoId: 'Xenova/test-embed',
        displayName: 'Test Embed',
        dimensions: 384,
        sizeMB: 1,
        quantization: 'int8',
        languageScope: 'en',
        files: [
          { path: 'config.json', sha256: sha256(configBody) },
          { path: 'onnx/model_quantized.onnx', sha256: sha256(onnxBody) },
        ],
      },
    ];

    const manager = createOnnxModelManager({
      modelsRoot,
      catalog,
      onProgress: (ev) => progressEvents.push(ev),
      fetchImpl: async (url) => {
        requestedUrls.push(url);
        const body = url.endsWith('config.json') ? configBody : onnxBody;
        const buf = Buffer.from(body, 'utf8');
        return new Response(buf, {
          status: 200,
          headers: { 'content-length': String(buf.byteLength) },
        });
      },
    });

    assert.equal(manager.isModelDownloaded('test-embed-int8'), false);
    const result = await manager.downloadModel('test-embed-int8', 'http://localhost:8080/hf/');
    assert.equal(result.ok, true);
    assert.equal(result.model.downloaded, true);
    assert.equal(manager.isModelDownloaded('test-embed-int8'), true);
    assert.equal(
      requestedUrls[0],
      'http://localhost:8080/hf/Xenova/test-embed/resolve/main/config.json',
    );
    assert.ok(progressEvents.some((e) => e.status === 'completed' && e.percent === 100));

    // No leftover .tmp files
    const modelDir = manager.getModelDir('test-embed-int8');
    assert.equal(fs.existsSync(path.join(modelDir, 'config.json.tmp')), false);
    assert.equal(fs.existsSync(path.join(modelDir, 'onnx/model_quantized.onnx.tmp')), false);

    // Delete frees disk space and marks not downloaded
    const deleted = manager.deleteModel('test-embed-int8');
    assert.equal(deleted.ok, true);
    assert.ok(deleted.freedBytes > 0);
    assert.equal(manager.isModelDownloaded('test-embed-int8'), false);
  });

  it('rejects corrupted downloads when SHA-256 does not match and removes .tmp files', async () => {
    const modelsRoot = makeRoot();
    const catalog = [
      {
        id: 'corrupt-model',
        task: 'embedding',
        hfRepoId: 'Xenova/corrupt',
        displayName: 'Corrupt',
        dimensions: 384,
        sizeMB: 1,
        quantization: 'int8',
        languageScope: 'en',
        files: [{ path: 'config.json', sha256: sha256('expected-content') }],
      },
    ];

    const manager = createOnnxModelManager({
      modelsRoot,
      catalog,
      fetchImpl: async () => new Response('tampered-content', { status: 200 }),
    });

    const result = await manager.downloadModel('corrupt-model');
    assert.equal(result.ok, false);
    assert.match(result.error, /SHA-256 mismatch/);
    assert.equal(manager.isModelDownloaded('corrupt-model'), false);
    assert.equal(
      fs.existsSync(path.join(manager.getModelDir('corrupt-model'), 'config.json.tmp')),
      false,
    );
  });

  it('verifies x-linked-etag SHA-256 across 302 redirects and ignores Xet CDN etag', async () => {
    const modelsRoot = makeRoot();
    const payload = 'real-onnx-model-bytes';
    const realSha256 = sha256(payload);
    const fakeXetHash = sha256('xet-cas-hash-not-raw-sha256');
    const catalog = [
      {
        id: 'xet-redirect-model',
        task: 'embedding',
        hfRepoId: 'Xenova/bge-small-zh-v1.5',
        displayName: 'BGE Small',
        dimensions: 512,
        sizeMB: 1,
        quantization: 'int8',
        languageScope: 'zh-en',
        files: [{ path: 'onnx/model_quantized.onnx' }],
      },
    ];

    const manager = createOnnxModelManager({
      modelsRoot,
      catalog,
      fetchImpl: async (url) => {
        if (url.startsWith('https://huggingface.co/')) {
          return new Response(null, {
            status: 302,
            headers: {
              location: 'https://us.gcp.cdn.hf.co/xet-bridge-us/file',
              'x-linked-etag': `"${realSha256}"`,
            },
          });
        }
        return new Response(payload, {
          status: 200,
          headers: {
            etag: `"${fakeXetHash}"`,
            'content-length': String(Buffer.byteLength(payload)),
          },
        });
      },
    });

    const result = await manager.downloadModel('xet-redirect-model');
    assert.equal(result.ok, true);
    assert.equal(manager.isModelDownloaded('xet-redirect-model'), true);
  });

  it('resolves official Hugging Face and custom mirror URLs properly', () => {
    assert.equal(
      resolveModelFileUrl('Xenova/bge-small-zh-v1.5', 'onnx/model_quantized.onnx', ''),
      'https://huggingface.co/Xenova/bge-small-zh-v1.5/resolve/main/onnx/model_quantized.onnx',
    );
    assert.equal(
      resolveModelFileUrl('Xenova/bge-small-zh-v1.5', 'config.json', 'https://hf-mirror.com/'),
      'https://hf-mirror.com/Xenova/bge-small-zh-v1.5/resolve/main/config.json',
    );
  });

  it('rejects non-200 responses, including 206 partial content', async () => {
    const modelsRoot = makeRoot();
    const partial = 'partial-bytes';
    const catalog = [
      makeCatalogModel('partial-model', [{ path: 'config.json', sha256: sha256(partial) }]),
    ];
    const manager = createOnnxModelManager({
      modelsRoot,
      catalog,
      fetchImpl: async () =>
        new Response(partial, {
          status: 206,
          headers: { 'content-length': String(Buffer.byteLength(partial)) },
        }),
    });

    const result = await manager.downloadModel('partial-model');
    assert.equal(result.ok, false);
    assert.match(result.error, /HTTP 206/);
    assert.equal(manager.isModelDownloaded('partial-model'), false);
    assert.equal(
      fs.existsSync(path.join(manager.getModelDir('partial-model'), 'config.json.tmp')),
      false,
    );
  });

  it('fails when neither pinned SHA-256 nor x-linked-etag checksum is available', async () => {
    const modelsRoot = makeRoot();
    const payload = 'unverified-bytes';
    const catalog = [makeCatalogModel('no-checksum-model', [{ path: 'config.json' }])];
    const manager = createOnnxModelManager({
      modelsRoot,
      catalog,
      fetchImpl: async () =>
        new Response(payload, {
          status: 200,
          headers: {
            etag: `"${sha256(payload)}"`,
            'content-length': String(Buffer.byteLength(payload)),
          },
        }),
    });

    const result = await manager.downloadModel('no-checksum-model');
    assert.equal(result.ok, false);
    assert.match(result.error, /missing checksum/i);
    assert.equal(manager.isModelDownloaded('no-checksum-model'), false);
  });

  it('accepts JSON-quoted 40-hex x-linked-etag by verifying the git blob SHA-1', async () => {
    const modelsRoot = makeRoot();
    const payload = '{"model_type":"bert"}';
    const buffer = Buffer.from(payload, 'utf8');
    const linkedSha1 = gitBlobSha1(buffer);
    const catalog = [makeCatalogModel('git-blob-model', [{ path: 'config.json' }])];
    const manager = createOnnxModelManager({
      modelsRoot,
      catalog,
      fetchImpl: async () => ({
        status: 200,
        headers: {
          'x-linked-etag': `"${linkedSha1}"`,
        },
        body: null,
        arrayBuffer: async () => buffer,
      }),
    });

    const result = await manager.downloadModel('git-blob-model');
    assert.equal(result.ok, true);
    assert.equal(manager.isModelDownloaded('git-blob-model'), true);

    const mismatchManager = createOnnxModelManager({
      modelsRoot: makeRoot(),
      catalog: [makeCatalogModel('git-blob-bad', [{ path: 'config.json' }])],
      fetchImpl: async () => ({
        status: 200,
        headers: {
          'x-linked-etag': `"${'0'.repeat(40)}"`,
          'content-length': String(buffer.byteLength),
        },
        body: null,
        arrayBuffer: async () => buffer,
      }),
    });
    const mismatch = await mismatchManager.downloadModel('git-blob-bad');
    assert.equal(mismatch.ok, false);
    assert.match(mismatch.error, /SHA-1 mismatch/);
  });

  it('rejects mirror URLs with credentials, query strings, fragments, or non-http protocols', async () => {
    assert.equal(normalizeMirrorBaseUrl('https://hf-mirror.com/hf/'), 'https://hf-mirror.com/hf');
    for (const badUrl of [
      'ftp://hf-mirror.com',
      'file:///tmp/hf',
      'https://user:pass@hf-mirror.com',
      'https://hf-mirror.com/?token=1',
      'https://hf-mirror.com/#fragment',
      'https://hf-mirror.com/hf#',
    ]) {
      assert.throws(() => normalizeMirrorBaseUrl(badUrl), /mirror URL/i, badUrl);
      assert.throws(
        () => resolveModelFileUrl('Xenova/model', 'config.json', badUrl),
        /mirror URL/i,
        badUrl,
      );
    }

    const manager = createOnnxModelManager({
      modelsRoot: makeRoot(),
      catalog: [
        makeCatalogModel('mirror-model', [{ path: 'config.json', sha256: 'a'.repeat(64) }]),
      ],
      fetchImpl: async () => new Response('unused', { status: 200 }),
    });
    const result = await manager.downloadModel('mirror-model', 'https://hf-mirror.com/#bad');
    assert.equal(result.ok, false);
    assert.match(result.error, /mirror URL/i);
  });

  it('blocks redirects to private hosts and non-HTTP protocols from public initial hosts', async () => {
    const modelsRoot = makeRoot();
    const payload = 'redirected-bytes';
    const catalog = [
      makeCatalogModel(
        'private-redirect-model',
        [{ path: 'config.json', sha256: sha256(payload) }],
        { hfRepoId: 'Xenova/public-model' },
      ),
    ];
    let fetchCalls = 0;
    const manager = createOnnxModelManager({
      modelsRoot,
      catalog,
      fetchImpl: async () => {
        fetchCalls += 1;
        return new Response(null, {
          status: 302,
          headers: { location: 'http://127.0.0.1/internal' },
        });
      },
    });

    const privateResult = await manager.downloadModel('private-redirect-model');
    assert.equal(privateResult.ok, false);
    assert.match(privateResult.error, /private or local host/i);
    assert.equal(fetchCalls, 1);

    let protocolCalls = 0;
    const protocolManager = createOnnxModelManager({
      modelsRoot: makeRoot(),
      catalog: [
        makeCatalogModel(
          'protocol-redirect-model',
          [{ path: 'config.json', sha256: sha256(payload) }],
          { hfRepoId: 'Xenova/public-model' },
        ),
      ],
      fetchImpl: async () => {
        protocolCalls += 1;
        return new Response(null, {
          status: 302,
          headers: { location: 'file:///etc/passwd' },
        });
      },
    });

    const protocolResult = await protocolManager.downloadModel('protocol-redirect-model');
    assert.equal(protocolResult.ok, false);
    assert.match(protocolResult.error, /non-HTTP\(S\)/i);
    assert.equal(protocolCalls, 1);
  });

  it('keeps the active download entry after cancellation until the download settles', async () => {
    const modelsRoot = makeRoot();
    const payload = 'overlap-bytes';
    const catalog = [
      makeCatalogModel('overlap-model', [{ path: 'config.json', sha256: sha256(payload) }]),
    ];
    let fetchCalls = 0;
    const manager = createOnnxModelManager({
      modelsRoot,
      catalog,
      fetchImpl: async (_url, init) => {
        fetchCalls += 1;
        if (fetchCalls === 1) {
          return new Promise((_resolve, reject) => {
            init.signal.addEventListener(
              'abort',
              () => reject(new DOMException('Aborted', 'AbortError')),
              { once: true },
            );
          });
        }
        return new Response(payload, {
          status: 200,
          headers: { 'content-length': String(Buffer.byteLength(payload)) },
        });
      },
    });

    const firstDownload = manager.downloadModel('overlap-model');
    assert.equal(manager.cancelDownload('overlap-model').ok, true);
    const overlapping = await manager.downloadModel('overlap-model');
    assert.equal(overlapping.ok, false);
    assert.match(overlapping.error, /already downloading/);

    const firstResult = await firstDownload;
    assert.equal(firstResult.ok, false);
    assert.equal(firstResult.cancelled, true);
    assert.equal(fetchCalls, 1);

    const secondResult = await manager.downloadModel('overlap-model');
    assert.equal(secondResult.ok, true);
    assert.equal(fetchCalls, 2);
  });

  it('rejects deleting a model while its download is active', async () => {
    const modelsRoot = makeRoot();
    const payload = 'busy-bytes';
    const catalog = [
      makeCatalogModel('busy-model', [{ path: 'config.json', sha256: sha256(payload) }]),
    ];
    const manager = createOnnxModelManager({
      modelsRoot,
      catalog,
      fetchImpl: async (_url, init) => {
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true },
          );
        });
      },
    });

    const download = manager.downloadModel('busy-model');
    const rejectedDelete = manager.deleteModel('busy-model');
    assert.equal(rejectedDelete.ok, false);
    assert.match(rejectedDelete.error, /downloading/i);

    manager.cancelDownload('busy-model');
    const cancelled = await download;
    assert.equal(cancelled.cancelled, true);

    const deleted = manager.deleteModel('busy-model');
    assert.equal(deleted.ok, true);
  });

  it('requires a valid manifest with pinned hashes and matching file sizes for readiness', async () => {
    const modelsRoot = makeRoot();
    const payload = 'manifest-check-bytes';
    const payloadSha = sha256(payload);
    const catalog = [
      makeCatalogModel('manifest-model', [{ path: 'config.json', sha256: payloadSha }]),
    ];
    const manager = createOnnxModelManager({
      modelsRoot,
      catalog,
      fetchImpl: async () =>
        new Response(payload, {
          status: 200,
          headers: { 'content-length': String(Buffer.byteLength(payload)) },
        }),
    });

    const downloaded = await manager.downloadModel('manifest-model');
    assert.equal(downloaded.ok, true);
    assert.equal(manager.isModelDownloaded('manifest-model'), true);

    const modelDir = manager.getModelDir('manifest-model');
    const configPath = path.join(modelDir, 'config.json');
    const manifestPath = path.join(modelDir, '.gsm-model-manifest.json');
    const manifestText = fs.readFileSync(manifestPath, 'utf8');
    const manifest = JSON.parse(manifestText);

    fs.appendFileSync(configPath, 'x');
    let status = manager.listModels().models.find((m) => m.id === 'manifest-model');
    assert.equal(status.downloaded, false);
    assert.deepEqual(status.missingFiles, ['config.json']);
    fs.writeFileSync(configPath, payload, 'utf8');
    assert.equal(manager.isModelDownloaded('manifest-model'), true);

    const wrongHashManifest = JSON.parse(manifestText);
    wrongHashManifest.files['config.json'].sha256 = '0'.repeat(64);
    fs.writeFileSync(manifestPath, JSON.stringify(wrongHashManifest), 'utf8');
    assert.equal(manager.isModelDownloaded('manifest-model'), false);
    fs.writeFileSync(manifestPath, manifestText, 'utf8');
    assert.equal(manager.isModelDownloaded('manifest-model'), true);

    fs.rmSync(manifestPath, { force: true });
    assert.equal(manager.isModelDownloaded('manifest-model'), false);
    fs.writeFileSync(manifestPath, '{not-json', 'utf8');
    assert.equal(manager.isModelDownloaded('manifest-model'), false);

    manifest.files['config.json'].bytes = manifest.files['config.json'].bytes + 1;
    fs.writeFileSync(manifestPath, JSON.stringify(manifest), 'utf8');
    status = manager.listModels().models.find((m) => m.id === 'manifest-model');
    assert.equal(status.downloaded, false);
    assert.deepEqual(status.missingFiles, ['config.json']);
  });
});

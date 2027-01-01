'use strict';

const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createOnnxModelManager, resolveModelFileUrl } = require('./onnxModelManager');

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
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
});

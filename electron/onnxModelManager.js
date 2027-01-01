'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { ALL_BUILTIN_ONNX_MODELS, findOnnxModelPreset } = require('./onnxModelCatalog');

const DEFAULT_HF_BASE_URL = 'https://huggingface.co';
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

function normalizeMirrorBaseUrl(mirrorBaseUrl) {
  if (typeof mirrorBaseUrl !== 'string' || !mirrorBaseUrl.trim()) {
    return DEFAULT_HF_BASE_URL;
  }
  return mirrorBaseUrl.trim().replace(/\/+$/, '');
}

function resolveModelFileUrl(hfRepoId, filePath, mirrorBaseUrl) {
  const base = normalizeMirrorBaseUrl(mirrorBaseUrl);
  const encodedPath = filePath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `${base}/${hfRepoId}/resolve/main/${encodedPath}`;
}

function extractExpectedSha256(fileSpec, headers) {
  if (fileSpec?.sha256 && SHA256_HEX_RE.test(fileSpec.sha256.trim())) {
    return fileSpec.sha256.trim().toLowerCase();
  }
  if (!headers || typeof headers.get !== 'function') return null;
  // Hugging Face Hub sets `x-linked-etag` to the Git LFS SHA-256 OID on the
  // initial redirect response. Do NOT fall back to a CDN `etag`, because Xet
  // CDN returns a 64-hex Xet CAS hash in `etag` that is not raw file SHA-256.
  const linkedEtag = headers.get('x-linked-etag') || '';
  const cleaned = linkedEtag.replace(/^W\//i, '').replace(/^"|"$/g, '').trim();
  if (SHA256_HEX_RE.test(cleaned)) {
    return cleaned.toLowerCase();
  }
  return null;
}

const MAX_REDIRECTS = 5;

async function fetchWithRedirectMetadata(fetchImpl, initialUrl, signal) {
  let currentUrl = initialUrl;
  let linkedSha256 = null;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await fetchImpl(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      signal,
    });

    if (!linkedSha256) {
      linkedSha256 = extractExpectedSha256(null, response.headers);
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers?.get?.('location');
      if (!location) {
        return { response, linkedSha256 };
      }
      // Cancel/consume body on redirect response if present to free sockets.
      try {
        await response.body?.cancel?.();
      } catch {
        // Ignore body cancel errors
      }
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    return { response, linkedSha256 };
  }

  throw new Error(`Too many redirects while downloading ${initialUrl}`);
}

function computeDirectorySize(dirPath) {
  let total = 0;
  let entries;
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      total += computeDirectorySize(full);
    } else if (entry.isFile() && !entry.name.endsWith('.tmp')) {
      try {
        total += fs.statSync(full).size;
      } catch {
        // Ignore stat race
      }
    }
  }
  return total;
}

function createOnnxModelManager(options) {
  const modelsRoot = path.resolve(options.modelsRoot);
  const fetchImpl = options.fetchImpl;
  const catalog = Array.isArray(options.catalog) ? options.catalog : ALL_BUILTIN_ONNX_MODELS;
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
  const activeDownloads = new Map();

  function getModelDir(modelId) {
    return path.join(modelsRoot, modelId);
  }

  function findPreset(modelId) {
    return catalog.find((m) => m.id === modelId) || findOnnxModelPreset(modelId);
  }

  function getModelStatus(preset) {
    const modelDir = getModelDir(preset.id);
    const missingFiles = [];
    for (const fileSpec of preset.files) {
      const targetPath = path.join(modelDir, fileSpec.path);
      try {
        const stat = fs.statSync(targetPath);
        if (!stat.isFile() || stat.size === 0) {
          missingFiles.push(fileSpec.path);
        }
      } catch {
        missingFiles.push(fileSpec.path);
      }
    }
    const downloaded = missingFiles.length === 0;
    const diskBytes = computeDirectorySize(modelDir);
    return {
      id: preset.id,
      task: preset.task,
      hfRepoId: preset.hfRepoId,
      displayName: preset.displayName,
      dimensions: preset.dimensions,
      sizeMB: preset.sizeMB,
      downloaded,
      diskBytes,
      modelDir,
      missingFiles,
    };
  }

  function listModels() {
    return {
      ok: true,
      modelsRoot,
      models: catalog.map((preset) => getModelStatus(preset)),
    };
  }

  async function downloadFileWithVerification(params) {
    const { modelId, hfRepoId, fileSpec, fileIndex, totalFiles, mirrorBaseUrl, signal, modelDir } =
      params;
    const targetPath = path.join(modelDir, fileSpec.path);
    const tmpPath = `${targetPath}.tmp`;
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });

    const url = resolveModelFileUrl(hfRepoId, fileSpec.path, mirrorBaseUrl);
    const { response, linkedSha256 } = await fetchWithRedirectMetadata(fetchImpl, url, signal);

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} while downloading ${fileSpec.path}`);
    }

    const totalBytes = Number(response.headers?.get?.('content-length') || 0);
    const expectedSha256 = extractExpectedSha256(fileSpec, response.headers) || linkedSha256;
    const hasher = crypto.createHash('sha256');
    const writeStream = fs.createWriteStream(tmpPath);
    let streamError = null;
    writeStream.on('error', (err) => {
      streamError = err;
    });

    const waitForDrain = () =>
      new Promise((resolve, reject) => {
        if (streamError) {
          reject(streamError);
          return;
        }
        const onDrain = () => {
          writeStream.off('error', onError);
          resolve();
        };
        const onError = (err) => {
          writeStream.off('drain', onDrain);
          reject(err);
        };
        writeStream.once('drain', onDrain);
        writeStream.once('error', onError);
      });

    let downloadedBytes = 0;
    try {
      if (response.body && typeof response.body.getReader === 'function') {
        const reader = response.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (signal?.aborted) {
            throw new DOMException('Download cancelled', 'AbortError');
          }
          if (streamError) throw streamError;
          const chunk = Buffer.from(value);
          hasher.update(chunk);
          downloadedBytes += chunk.byteLength;
          if (!writeStream.write(chunk)) {
            await waitForDrain();
          }
          const fileFraction = totalBytes > 0 ? Math.min(1, downloadedBytes / totalBytes) : 0;
          const overallPercent = Math.min(
            99,
            Math.round(((fileIndex + fileFraction) / Math.max(1, totalFiles)) * 100),
          );
          onProgress({
            modelId,
            file: fileSpec.path,
            fileIndex,
            totalFiles,
            downloadedBytes,
            totalBytes,
            percent: overallPercent,
            status: 'downloading',
          });
        }
      } else {
        const arrayBuf = await response.arrayBuffer();
        const chunk = Buffer.from(arrayBuf);
        hasher.update(chunk);
        downloadedBytes = chunk.byteLength;
        writeStream.write(chunk);
      }

      if (streamError) throw streamError;
      await new Promise((resolve, reject) => {
        writeStream.end((err) => (err ? reject(err) : resolve()));
      });
      if (streamError) throw streamError;

      if (downloadedBytes === 0 || (totalBytes > 0 && downloadedBytes !== totalBytes)) {
        throw new Error(
          `Incomplete download for ${fileSpec.path}: expected ${totalBytes} bytes, got ${downloadedBytes}`,
        );
      }

      onProgress({
        modelId,
        file: fileSpec.path,
        fileIndex,
        totalFiles,
        downloadedBytes,
        totalBytes: totalBytes || downloadedBytes,
        percent: Math.min(99, Math.round(((fileIndex + 1) / Math.max(1, totalFiles)) * 100)),
        status: 'verifying',
      });

      const actualSha256 = hasher.digest('hex').toLowerCase();
      if (expectedSha256 && actualSha256 !== expectedSha256) {
        throw new Error(
          `SHA-256 mismatch for ${fileSpec.path}: expected ${expectedSha256}, got ${actualSha256}`,
        );
      }

      fs.renameSync(tmpPath, targetPath);
      return { path: targetPath, sha256: actualSha256, bytes: downloadedBytes };
    } catch (err) {
      try {
        writeStream.destroy();
      } catch {
        // Ignore stream destroy error
      }
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // Ignore tmp cleanup error
      }
      throw err;
    }
  }

  async function downloadModel(modelId, mirrorBaseUrl = '') {
    const preset = findPreset(modelId);
    if (!preset) {
      return { ok: false, error: `Unknown ONNX model preset: ${modelId}` };
    }
    if (activeDownloads.has(modelId)) {
      return { ok: false, error: `Model ${modelId} is already downloading` };
    }

    const controller = new AbortController();
    activeDownloads.set(modelId, controller);
    const modelDir = getModelDir(preset.id);

    try {
      fs.mkdirSync(modelDir, { recursive: true });
      const totalFiles = preset.files.length;
      const manifest = {
        modelId: preset.id,
        hfRepoId: preset.hfRepoId,
        downloadedAt: new Date().toISOString(),
        files: {},
      };

      for (let i = 0; i < totalFiles; i += 1) {
        if (controller.signal.aborted) {
          throw new DOMException('Download cancelled', 'AbortError');
        }
        const fileSpec = preset.files[i];
        const fileResult = await downloadFileWithVerification({
          modelId: preset.id,
          hfRepoId: preset.hfRepoId,
          fileSpec,
          fileIndex: i,
          totalFiles,
          mirrorBaseUrl,
          signal: controller.signal,
          modelDir,
        });
        manifest.files[fileSpec.path] = {
          sha256: fileResult.sha256,
          bytes: fileResult.bytes,
        };
      }

      const manifestPath = path.join(modelDir, '.gsm-model-manifest.json');
      const manifestTmp = `${manifestPath}.tmp`;
      fs.writeFileSync(manifestTmp, JSON.stringify(manifest, null, 2), 'utf8');
      fs.renameSync(manifestTmp, manifestPath);

      const status = getModelStatus(preset);
      onProgress({
        modelId: preset.id,
        file: '',
        fileIndex: totalFiles,
        totalFiles,
        downloadedBytes: status.diskBytes,
        totalBytes: status.diskBytes,
        percent: 100,
        status: 'completed',
      });
      return { ok: true, model: status };
    } catch (err) {
      const cancelled =
        controller.signal.aborted ||
        (err instanceof Error &&
          (err.name === 'AbortError' || err.message === 'Download cancelled'));
      onProgress({
        modelId: preset.id,
        file: '',
        fileIndex: 0,
        totalFiles: preset.files.length,
        downloadedBytes: 0,
        totalBytes: 0,
        percent: 0,
        status: cancelled ? 'cancelled' : 'error',
        error: cancelled ? undefined : err instanceof Error ? err.message : String(err),
      });
      if (cancelled) {
        return { ok: false, cancelled: true, error: 'Download cancelled' };
      }
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      activeDownloads.delete(modelId);
    }
  }

  function cancelDownload(modelId) {
    const controller = activeDownloads.get(modelId);
    if (controller) {
      controller.abort();
      activeDownloads.delete(modelId);
    }
    return { ok: true };
  }

  function deleteModel(modelId) {
    const preset = findPreset(modelId);
    if (!preset) {
      return { ok: false, error: `Unknown ONNX model preset: ${modelId}` };
    }
    cancelDownload(modelId);
    const modelDir = getModelDir(preset.id);
    const freedBytes = computeDirectorySize(modelDir);
    if (fs.existsSync(modelDir)) {
      fs.rmSync(modelDir, { recursive: true, force: true });
    }
    return { ok: true, freedBytes };
  }

  function isModelDownloaded(modelId) {
    const preset = findPreset(modelId);
    if (!preset) return false;
    return getModelStatus(preset).downloaded;
  }

  return {
    listModels,
    downloadModel,
    cancelDownload,
    deleteModel,
    isModelDownloaded,
    getModelDir,
  };
}

module.exports = {
  createOnnxModelManager,
  normalizeMirrorBaseUrl,
  resolveModelFileUrl,
  extractExpectedSha256,
};

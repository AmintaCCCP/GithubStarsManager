'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const { ALL_BUILTIN_ONNX_MODELS, findOnnxModelPreset } = require('./onnxModelCatalog');

const DEFAULT_HF_BASE_URL = 'https://huggingface.co';
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;
const SHA1_HEX_RE = /^[a-f0-9]{40}$/i;
const MANIFEST_FILE_NAME = '.gsm-model-manifest.json';

function normalizeMirrorBaseUrl(mirrorBaseUrl) {
  if (typeof mirrorBaseUrl !== 'string' || !mirrorBaseUrl.trim()) {
    return DEFAULT_HF_BASE_URL;
  }
  const trimmed = mirrorBaseUrl.trim();
  if (trimmed.includes('?') || trimmed.includes('#')) {
    throw new Error('Mirror URL must not contain a query string or fragment');
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid mirror URL: ${trimmed}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Mirror URL must use http or https: ${trimmed}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('Mirror URL must not contain credentials');
  }
  if (!parsed.hostname) {
    throw new Error(`Invalid mirror URL: ${trimmed}`);
  }
  return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
}

function resolveModelFileUrl(hfRepoId, filePath, mirrorBaseUrl) {
  const base = normalizeMirrorBaseUrl(mirrorBaseUrl);
  const encodedPath = filePath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `${base}/${hfRepoId}/resolve/main/${encodedPath}`;
}

function getHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name);
  const lowerName = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lowerName) return headers[key];
  }
  return null;
}

function parseLinkedEtagChecksum(headers) {
  // Hugging Face Hub sets `x-linked-etag` to the Git LFS SHA-256 OID on the
  // initial redirect response. Do NOT fall back to a CDN `etag`, because Xet
  // CDN returns a 64-hex Xet CAS hash in `etag` that is not raw file SHA-256.
  // Small files stored directly in git use a 40-hex git blob SHA-1 instead.
  const linkedEtag = getHeader(headers, 'x-linked-etag') || '';
  const cleaned = String(linkedEtag).replace(/^W\//i, '').replace(/^"|"$/g, '').trim();
  if (SHA256_HEX_RE.test(cleaned)) {
    return { algorithm: 'sha256', value: cleaned.toLowerCase() };
  }
  if (SHA1_HEX_RE.test(cleaned)) {
    return { algorithm: 'git-blob-sha1', value: cleaned.toLowerCase() };
  }
  return null;
}

function extractExpectedChecksum(fileSpec, headers) {
  if (fileSpec && fileSpec.sha256 != null) {
    const pinned = String(fileSpec.sha256).trim();
    if (!SHA256_HEX_RE.test(pinned)) {
      throw new Error(`Invalid pinned SHA-256 for ${fileSpec.path || 'file'}`);
    }
    return { algorithm: 'sha256', value: pinned.toLowerCase() };
  }
  return parseLinkedEtagChecksum(headers);
}

function extractExpectedSha256(fileSpec, headers) {
  const checksum = extractExpectedChecksum(fileSpec, headers);
  return checksum && checksum.algorithm === 'sha256' ? checksum.value : null;
}

function hashGitBlobFile(filePath, size) {
  return new Promise((resolve, reject) => {
    const hasher = crypto.createHash('sha1').update(`blob ${size}\0`);
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hasher.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hasher.digest('hex').toLowerCase()));
  });
}

const MAX_REDIRECTS = 5;

function isPrivateOrLocalHost(hostname) {
  let host = String(hostname || '')
    .trim()
    .toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  host = host.replace(/\.$/, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;

  if (net.isIPv4(host)) {
    const octets = host.split('.').map(Number);
    const [a, b] = octets;
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }

  if (net.isIPv6(host)) {
    if (host === '::1' || host === '::') return true;
    if (
      host.startsWith('fe8') ||
      host.startsWith('fe9') ||
      host.startsWith('fea') ||
      host.startsWith('feb')
    ) {
      return true;
    }
    if (host.startsWith('fc') || host.startsWith('fd')) return true;
    if (host.startsWith('::ffff:')) {
      const mapped = host.slice('::ffff:'.length);
      if (net.isIPv4(mapped)) return isPrivateOrLocalHost(mapped);
      const groups = mapped.split(':');
      if (groups.length === 2) {
        const high = Number.parseInt(groups[0], 16);
        const low = Number.parseInt(groups[1], 16);
        if (Number.isFinite(high) && Number.isFinite(low)) {
          const dotted = `${(high >> 8) & 255}.${high & 255}.${(low >> 8) & 255}.${low & 255}`;
          return isPrivateOrLocalHost(dotted);
        }
      }
    }
  }
  return false;
}

function validateHttpUrl(rawUrl, initialIsPublic) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid ONNX download URL: ${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Blocked non-HTTP(S) ONNX download URL: ${parsed.protocol}`);
  }
  if (initialIsPublic && isPrivateOrLocalHost(parsed.hostname)) {
    throw new Error(`Blocked redirect to private or local host: ${parsed.hostname}`);
  }
  return parsed;
}

async function fetchWithRedirectMetadata(fetchImpl, initialUrl, signal) {
  const parsedInitial = validateHttpUrl(initialUrl, false);
  const initialIsPublic = !isPrivateOrLocalHost(parsedInitial.hostname);
  let currentUrl = parsedInitial.toString();
  let linkedChecksum = null;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    validateHttpUrl(currentUrl, hop === 0 ? false : initialIsPublic);
    const response = await fetchImpl(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      signal,
    });

    if (!linkedChecksum) {
      linkedChecksum = parseLinkedEtagChecksum(response.headers);
    }

    if (response.status >= 300 && response.status < 400) {
      const location = getHeader(response.headers, 'location');
      if (!location) {
        return { response, linkedChecksum };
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

    return { response, linkedChecksum };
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

  function readManifest(modelDir) {
    try {
      const raw = fs.readFileSync(path.join(modelDir, MANIFEST_FILE_NAME), 'utf8');
      const parsed = JSON.parse(raw);
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        !parsed.files ||
        typeof parsed.files !== 'object'
      ) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  function getModelStatus(preset) {
    const modelDir = getModelDir(preset.id);
    const manifest = readManifest(modelDir);
    const missingFiles = [];
    for (const fileSpec of preset.files) {
      const targetPath = path.join(modelDir, fileSpec.path);
      try {
        const stat = fs.statSync(targetPath);
        const manifestEntry = manifest?.files?.[fileSpec.path];
        const manifestSha =
          typeof manifestEntry?.sha256 === 'string'
            ? manifestEntry.sha256.trim().toLowerCase()
            : '';
        const manifestBytes = Number(manifestEntry?.bytes);
        const pinnedSha =
          typeof fileSpec.sha256 === 'string' ? fileSpec.sha256.trim().toLowerCase() : null;
        const validEntry =
          Boolean(manifestEntry) &&
          typeof manifestEntry === 'object' &&
          SHA256_HEX_RE.test(manifestSha) &&
          Number.isSafeInteger(manifestBytes) &&
          manifestBytes > 0 &&
          (!pinnedSha || pinnedSha === manifestSha) &&
          stat.isFile() &&
          stat.size > 0 &&
          stat.size === manifestBytes;
        if (!validEntry) {
          missingFiles.push(fileSpec.path);
        }
      } catch {
        missingFiles.push(fileSpec.path);
      }
    }
    const downloaded = Boolean(manifest) && missingFiles.length === 0;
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
    const url = resolveModelFileUrl(hfRepoId, fileSpec.path, mirrorBaseUrl);
    const pinnedChecksum = extractExpectedChecksum(fileSpec, null);
    const { response, linkedChecksum } = await fetchWithRedirectMetadata(fetchImpl, url, signal);

    if (response.status !== 200) {
      try {
        await response.body?.cancel?.();
      } catch {
        // Ignore body cancel errors
      }
      throw new Error(`HTTP ${response.status} while downloading ${fileSpec.path}`);
    }

    if (signal?.aborted) {
      try {
        await response.body?.cancel?.();
      } catch {
        // Ignore body cancel errors
      }
      throw new DOMException('Download cancelled', 'AbortError');
    }

    const checksum = pinnedChecksum || linkedChecksum;
    if (!checksum) {
      try {
        await response.body?.cancel?.();
      } catch {
        // Ignore body cancel errors
      }
      throw new Error(`Missing checksum for ${fileSpec.path}; refusing unverified download`);
    }

    const targetPath = path.join(modelDir, fileSpec.path);
    const tmpPath = `${targetPath}.tmp`;
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });

    const totalBytes = Number(getHeader(response.headers, 'content-length') || 0);

    const sha256Hasher = crypto.createHash('sha256');
    const gitBlobHasher =
      checksum.algorithm === 'git-blob-sha1' && totalBytes > 0 ? crypto.createHash('sha1') : null;
    if (gitBlobHasher) {
      gitBlobHasher.update(`blob ${totalBytes}\0`);
    }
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
          sha256Hasher.update(chunk);
          gitBlobHasher?.update(chunk);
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
        sha256Hasher.update(chunk);
        gitBlobHasher?.update(chunk);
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
      if (signal?.aborted) {
        throw new DOMException('Download cancelled', 'AbortError');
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

      const actualSha256 = sha256Hasher.digest('hex').toLowerCase();
      if (checksum.algorithm === 'sha256') {
        if (actualSha256 !== checksum.value) {
          throw new Error(
            `SHA-256 mismatch for ${fileSpec.path}: expected ${checksum.value}, got ${actualSha256}`,
          );
        }
      } else {
        const actualGitBlobSha1 = gitBlobHasher
          ? gitBlobHasher.digest('hex').toLowerCase()
          : await hashGitBlobFile(tmpPath, downloadedBytes);
        if (actualGitBlobSha1 !== checksum.value) {
          throw new Error(
            `SHA-1 mismatch for ${fileSpec.path}: expected ${checksum.value}, got ${actualGitBlobSha1}`,
          );
        }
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
        if (controller.signal.aborted) {
          throw new DOMException('Download cancelled', 'AbortError');
        }
      }

      const manifestPath = path.join(modelDir, MANIFEST_FILE_NAME);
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
      if (activeDownloads.get(modelId) === controller) {
        activeDownloads.delete(modelId);
      }
    }
  }

  function cancelDownload(modelId) {
    const controller = activeDownloads.get(modelId);
    if (controller) {
      controller.abort();
    }
    return { ok: true };
  }

  function deleteModel(modelId) {
    const preset = findPreset(modelId);
    if (!preset) {
      return { ok: false, error: `Unknown ONNX model preset: ${modelId}` };
    }
    if (activeDownloads.has(preset.id)) {
      return { ok: false, error: `Model ${preset.id} is still downloading` };
    }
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
  extractExpectedChecksum,
  isPrivateOrLocalHost,
};

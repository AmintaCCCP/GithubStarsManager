'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { MAX_RELEASE_ASSET_BYTES, safeAssetName } = require('./plugins/releaseDownload');
const { followRedirectsManually } = require('./mainFetch');

const PROGRESS_THROTTLE_MS = 150;
const MAX_TASK_HISTORY = 50;
const TRUSTED_GITHUB_AUTH_HOSTS = new Set(['api.github.com', 'github.com', 'codeload.github.com']);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function isSafeHttpDownloadUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

function isAllowedGitHubAuthUrl(value) {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      TRUSTED_GITHUB_AUTH_HOSTS.has(url.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

function normalizeExpectedSha256(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  const stripped = trimmed.startsWith('sha256:') ? trimmed.slice(7).trim() : trimmed;
  return /^[0-9a-f]{64}$/.test(stripped) ? stripped : null;
}

function resolveUniqueFilePath(directory, fileName) {
  const safeName = safeAssetName(fileName);
  const parsed = path.parse(safeName);
  let candidate = path.join(directory, safeName);
  let counter = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(directory, `${parsed.name} (${counter})${parsed.ext}`);
    counter += 1;
  }
  return candidate;
}

function readPersistedDownloadDir(configPath) {
  if (typeof configPath !== 'string' || !configPath.trim()) return '';
  try {
    if (!fs.existsSync(configPath)) return '';
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (parsed && typeof parsed.customDownloadDir === 'string') {
      return parsed.customDownloadDir.trim();
    }
  } catch {
    // Ignore corrupt config and fall back to default directory
  }
  return '';
}

function writePersistedDownloadDir(configPath, customDownloadDir) {
  if (typeof configPath !== 'string' || !configPath.trim()) return;
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify({ customDownloadDir }, null, 2), 'utf8');
}

function isExistingWritableDirectory(dirPath) {
  try {
    if (!fs.statSync(dirPath).isDirectory()) return false;
    fs.accessSync(dirPath, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function ensureWritableDirectory(dirPath) {
  try {
    fs.mkdirSync(dirPath, { recursive: true });
    return isExistingWritableDirectory(dirPath);
  } catch {
    return false;
  }
}

/**
 * 桌面端内置 Release 资产流式下载管理器。
 * 复用流式 pipeline + .part 临时文件原子重命名，避免渲染进程内存缓冲大文件。
 */
function createReleaseDownloader({
  fetchImpl,
  getDefaultDownloadDir,
  configPath,
  showSaveDialog,
  revealItemInFolder,
  onUpdate,
  throttleMs = PROGRESS_THROTTLE_MS,
}) {
  /** @type {Map<string, object>} */
  const tasks = new Map();
  /** @type {Map<string, AbortController>} */
  const controllers = new Map();
  /** @type {Map<string, object>} */
  const startPayloads = new Map();

  let customDownloadDir = readPersistedDownloadDir(configPath);
  let lastBroadcastAt = 0;
  let pendingTimer = null;

  function resolveDefaultDir() {
    return typeof getDefaultDownloadDir === 'function' ? getDefaultDownloadDir() : process.cwd();
  }

  function resolveDownloadDir() {
    const defaultDir = resolveDefaultDir();
    if (customDownloadDir && isExistingWritableDirectory(customDownloadDir)) {
      return customDownloadDir;
    }
    fs.mkdirSync(defaultDir, { recursive: true });
    return defaultDir;
  }

  function getDownloadDir() {
    const defaultDir = resolveDefaultDir();
    const isCustom = Boolean(customDownloadDir && isExistingWritableDirectory(customDownloadDir));
    return {
      downloadDir: isCustom ? customDownloadDir : defaultDir,
      defaultDir,
      isCustom,
    };
  }

  function setDownloadDir(dirPath) {
    if (typeof dirPath !== 'string' || !dirPath.trim()) {
      return { success: false, error: 'Download directory path is required', ...getDownloadDir() };
    }
    const trimmed = dirPath.trim();
    if (trimmed.includes('\0') || !path.isAbsolute(trimmed)) {
      return {
        success: false,
        error: 'Download directory must be an absolute path without null bytes',
        ...getDownloadDir(),
      };
    }
    const resolved = path.resolve(trimmed);
    if (!ensureWritableDirectory(resolved)) {
      return {
        success: false,
        error: 'Selected directory is not writable or cannot be created',
        ...getDownloadDir(),
      };
    }
    const previousDir = customDownloadDir;
    customDownloadDir = resolved;
    try {
      writePersistedDownloadDir(configPath, customDownloadDir);
    } catch (error) {
      customDownloadDir = previousDir;
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to save download directory',
        ...getDownloadDir(),
      };
    }
    return { success: true, ...getDownloadDir() };
  }

  function resetDownloadDir() {
    const previousDir = customDownloadDir;
    customDownloadDir = '';
    try {
      writePersistedDownloadDir(configPath, '');
    } catch (error) {
      customDownloadDir = previousDir;
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to reset download directory',
        ...getDownloadDir(),
      };
    }
    return { success: true, ...getDownloadDir() };
  }

  function serializeTask(task) {
    return {
      id: task.id,
      key: task.key,
      url: task.url,
      fileName: task.fileName,
      repoFullName: task.repoFullName,
      tagName: task.tagName,
      status: task.status,
      receivedBytes: task.receivedBytes,
      totalBytes: task.totalBytes,
      speedBytesPerSec: task.speedBytesPerSec,
      filePath: task.filePath,
      sha256: task.sha256,
      expectedSha256: task.expectedSha256,
      checksumStatus: task.checksumStatus,
      error: task.error,
      startedAt: task.startedAt,
      updatedAt: task.updatedAt,
    };
  }

  function list() {
    return Array.from(tasks.values())
      .sort((a, b) => b.startedAt - a.startedAt)
      .map(serializeTask);
  }

  function trimHistory() {
    const ordered = Array.from(tasks.values()).sort((a, b) => b.startedAt - a.startedAt);
    if (ordered.length <= MAX_TASK_HISTORY) return;
    for (const item of ordered.slice(MAX_TASK_HISTORY)) {
      if (item.status !== 'downloading') {
        tasks.delete(item.id);
        startPayloads.delete(item.id);
      }
    }
  }

  function emitUpdate(immediate = false) {
    if (typeof onUpdate !== 'function') return;
    const now = Date.now();
    const fire = () => {
      pendingTimer = null;
      lastBroadcastAt = Date.now();
      try {
        onUpdate(list());
      } catch {
        /* ignore renderer listener errors */
      }
    };
    if (immediate || throttleMs <= 0 || now - lastBroadcastAt >= throttleMs) {
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        pendingTimer = null;
      }
      fire();
      return;
    }
    if (!pendingTimer) {
      pendingTimer = setTimeout(fire, Math.max(10, throttleMs - (now - lastBroadcastAt)));
    }
  }

  async function executeDownload(taskId, payload, destinationPath) {
    const task = tasks.get(taskId);
    if (!task) return;

    const controller = new AbortController();
    controllers.set(taskId, controller);

    const tempPath = `${destinationPath}.part-${process.pid}-${Date.now()}`;
    let lastSpeedSampleAt = Date.now();
    let lastSpeedSampleBytes = 0;

    try {
      const headers = {};
      const hasAuthToken = typeof payload.authToken === 'string' && payload.authToken.length > 0;
      if (hasAuthToken) {
        if (!isAllowedGitHubAuthUrl(payload.url)) {
          throw new Error('Authenticated downloads are restricted to trusted GitHub HTTPS hosts');
        }
        headers.Authorization = `Bearer ${payload.authToken}`;
        headers.Accept = 'application/octet-stream';
      }

      const safeRedirectFetch = async (targetUrl, fetchOptions) => {
        if (hasAuthToken && new URL(targetUrl).protocol !== 'https:') {
          throw new Error('Authenticated download redirect to non-HTTPS URL blocked');
        }
        const res = await fetchImpl(targetUrl, fetchOptions);
        if (
          REDIRECT_STATUSES.has(res.status) &&
          res.body &&
          typeof res.body.cancel === 'function'
        ) {
          try {
            await res.body.cancel();
          } catch {
            /* ignore body cancel errors on intermediate redirect */
          }
        }
        return res;
      };

      const response = await followRedirectsManually(safeRedirectFetch, payload.url, {
        signal: controller.signal,
        headers,
      });

      if (!response.ok || !response.body) {
        throw new Error(`HTTP ${response.status}`);
      }

      const contentLengthHeader =
        typeof response.headers?.get === 'function' ? response.headers.get('content-length') : null;
      const parsedLength = contentLengthHeader ? Number(contentLengthHeader) : 0;
      if (Number.isFinite(parsedLength) && parsedLength > 0) {
        task.totalBytes = parsedLength;
      }

      const hash = crypto.createHash('sha256');
      let received = 0;

      const tracker = new Transform({
        transform(chunk, _encoding, callback) {
          received += chunk.length;
          if (received > MAX_RELEASE_ASSET_BYTES) {
            callback(new Error('Downloaded asset exceeded the maximum allowed size'));
            return;
          }
          hash.update(chunk);
          task.receivedBytes = received;
          const now = Date.now();
          const elapsedMs = now - lastSpeedSampleAt;
          if (elapsedMs >= 200) {
            const deltaBytes = received - lastSpeedSampleBytes;
            task.speedBytesPerSec = Math.max(0, Math.round((deltaBytes * 1000) / elapsedMs));
            lastSpeedSampleAt = now;
            lastSpeedSampleBytes = received;
          }
          task.updatedAt = now;
          emitUpdate(false);
          callback(null, chunk);
        },
      });

      await pipeline(
        Readable.fromWeb(response.body),
        tracker,
        fs.createWriteStream(tempPath, { flags: 'wx' }),
        { signal: controller.signal },
      );

      const digest = hash.digest('hex');
      task.sha256 = digest;
      const expectedSha256 = normalizeExpectedSha256(payload.expectedSha256);
      task.expectedSha256 = expectedSha256;
      if (expectedSha256) {
        if (expectedSha256 !== digest) {
          task.checksumStatus = 'mismatch';
          throw new Error('SHA-256 checksum mismatch');
        }
        task.checksumStatus = 'verified';
      } else {
        task.checksumStatus = 'unverified';
      }

      fs.renameSync(tempPath, destinationPath);
      task.status = 'completed';
      task.receivedBytes = received;
      if (!task.totalBytes || task.totalBytes < received) {
        task.totalBytes = received;
      }
      task.speedBytesPerSec = 0;
      task.filePath = destinationPath;
      task.sha256 = digest;
      task.error = null;
      task.updatedAt = Date.now();
      emitUpdate(true);
    } catch (error) {
      try {
        fs.rmSync(tempPath, { force: true });
      } catch {
        /* best-effort cleanup */
      }
      const aborted =
        controller.signal.aborted ||
        (error instanceof Error && (error.name === 'AbortError' || error.code === 'ABORT_ERR'));
      task.status = aborted ? 'canceled' : 'failed';
      task.speedBytesPerSec = 0;
      task.error = aborted ? null : error instanceof Error ? error.message : 'Download failed';
      task.updatedAt = Date.now();
      emitUpdate(true);
    } finally {
      if (controllers.get(taskId) === controller) {
        controllers.delete(taskId);
      }
      trimHistory();
    }
  }

  async function start(request, ownerWindow) {
    if (!request || typeof request !== 'object') {
      return { success: false, error: 'Invalid download request' };
    }
    const url = typeof request.url === 'string' ? request.url.trim() : '';
    if (!isSafeHttpDownloadUrl(url)) {
      return { success: false, error: 'Invalid download URL' };
    }
    const hasAuthToken = typeof request.authToken === 'string' && request.authToken.length > 0;
    if (hasAuthToken) {
      if (new URL(url).protocol !== 'https:') {
        return { success: false, error: 'Authenticated downloads require an HTTPS URL' };
      }
      if (!isAllowedGitHubAuthUrl(url)) {
        return {
          success: false,
          error: 'Authenticated downloads are restricted to trusted GitHub HTTPS hosts',
        };
      }
    }
    const fileName = safeAssetName(request.fileName || path.basename(new URL(url).pathname));
    const key = typeof request.key === 'string' && request.key ? request.key : url;
    const totalBytes =
      Number.isFinite(request.size) && request.size > 0 ? Math.floor(request.size) : 0;

    // Prevent duplicate concurrent download for the same asset key
    for (const existing of tasks.values()) {
      if (existing.key === key && existing.status === 'downloading') {
        return { success: true, task: serializeTask(existing) };
      }
    }

    let destinationPath;
    if (request.promptSaveDialog && typeof showSaveDialog === 'function') {
      const targetDir = resolveDownloadDir();
      const selection = await showSaveDialog(ownerWindow, {
        defaultPath: path.join(targetDir, fileName),
        properties: ['showOverwriteConfirmation', 'createDirectory'],
      });
      if (selection.canceled || !selection.filePath) {
        return { success: false, canceled: true };
      }
      destinationPath = selection.filePath;
    } else {
      const targetDir = resolveDownloadDir();
      destinationPath = resolveUniqueFilePath(targetDir, fileName);
    }

    const now = Date.now();
    const id = `dl-${now}-${crypto.randomBytes(4).toString('hex')}`;
    const normalizedExpectedSha256 = normalizeExpectedSha256(request.expectedSha256);
    const payload = {
      url,
      fileName: path.basename(destinationPath),
      key,
      size: totalBytes,
      repoFullName: typeof request.repoFullName === 'string' ? request.repoFullName : '',
      tagName: typeof request.tagName === 'string' ? request.tagName : '',
      authToken: typeof request.authToken === 'string' ? request.authToken : undefined,
      expectedSha256: normalizedExpectedSha256 ?? undefined,
    };

    const task = {
      id,
      key,
      url,
      fileName: payload.fileName,
      repoFullName: payload.repoFullName,
      tagName: payload.tagName,
      status: 'downloading',
      receivedBytes: 0,
      totalBytes,
      speedBytesPerSec: 0,
      filePath: destinationPath,
      sha256: null,
      expectedSha256: normalizedExpectedSha256,
      checksumStatus: 'unverified',
      error: null,
      startedAt: now,
      updatedAt: now,
    };

    tasks.set(id, task);
    startPayloads.set(id, payload);
    emitUpdate(true);

    // Run streaming download in background without blocking IPC response
    void executeDownload(id, payload, destinationPath);
    return { success: true, task: serializeTask(task) };
  }

  function cancel(taskId) {
    const task = tasks.get(taskId);
    if (!task) {
      return { success: false, error: 'Download task not found' };
    }
    const controller = controllers.get(taskId);
    if (controller) {
      controller.abort();
      return { success: true };
    }
    if (task.status === 'downloading') {
      task.status = 'canceled';
      task.speedBytesPerSec = 0;
      task.updatedAt = Date.now();
      emitUpdate(true);
    }
    return { success: true };
  }

  function retry(taskId) {
    const task = tasks.get(taskId);
    const payload = startPayloads.get(taskId);
    if (!task || !payload) {
      return { success: false, error: 'Download task not found' };
    }
    if (task.status === 'downloading') {
      return { success: true, task: serializeTask(task) };
    }
    const fallbackDir = resolveDownloadDir();
    const canReuseOriginalDir = Boolean(
      task.filePath && isExistingWritableDirectory(path.dirname(task.filePath)),
    );
    const targetDir = canReuseOriginalDir ? path.dirname(task.filePath) : fallbackDir;
    fs.mkdirSync(targetDir, { recursive: true });
    const destinationPath =
      canReuseOriginalDir && !fs.existsSync(task.filePath)
        ? task.filePath
        : resolveUniqueFilePath(targetDir, payload.fileName || task.fileName);

    const now = Date.now();
    task.status = 'downloading';
    task.receivedBytes = 0;
    task.speedBytesPerSec = 0;
    task.filePath = destinationPath;
    task.fileName = path.basename(destinationPath);
    task.sha256 = null;
    task.checksumStatus = 'unverified';
    task.error = null;
    task.startedAt = now;
    task.updatedAt = now;
    emitUpdate(true);

    void executeDownload(taskId, payload, destinationPath);
    return { success: true, task: serializeTask(task) };
  }

  function clearCompleted() {
    let removed = 0;
    for (const [id, task] of tasks.entries()) {
      if (task.status !== 'downloading') {
        tasks.delete(id);
        startPayloads.delete(id);
        removed += 1;
      }
    }
    if (removed > 0) emitUpdate(true);
    return { success: true, removed };
  }

  function revealInFolder(taskId) {
    const task = tasks.get(taskId);
    if (!task || !task.filePath) {
      return { success: false, code: 'TASK_NOT_FOUND', error: 'Download task not found' };
    }
    if (!fs.existsSync(task.filePath)) {
      if (task.status === 'completed') {
        tasks.delete(taskId);
        startPayloads.delete(taskId);
        emitUpdate(true);
      }
      return {
        success: false,
        code: 'FILE_NOT_FOUND',
        error: 'Downloaded file was moved or deleted',
      };
    }
    if (typeof revealItemInFolder === 'function') {
      revealItemInFolder(task.filePath);
    }
    return { success: true };
  }

  function dispose() {
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
    for (const controller of controllers.values()) {
      controller.abort();
    }
    controllers.clear();
  }

  return {
    start,
    cancel,
    retry,
    list,
    clearCompleted,
    revealInFolder,
    getDownloadDir,
    setDownloadDir,
    resetDownloadDir,
    dispose,
  };
}

module.exports = {
  createReleaseDownloader,
  isAllowedGitHubAuthUrl,
  isSafeHttpDownloadUrl,
  resolveUniqueFilePath,
};

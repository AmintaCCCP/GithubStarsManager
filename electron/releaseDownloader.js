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
const CHECKSUM_MANIFEST_MAX_BYTES = 512 * 1024;
const CHECKSUM_MANIFEST_TIMEOUT_MS = 5000;
const TRUSTED_GITHUB_AUTH_HOSTS = new Set(['api.github.com', 'github.com', 'codeload.github.com']);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function createCodedError(code, message, meta) {
  const err = new Error(message);
  err.code = code;
  if (meta && typeof meta === 'object') {
    err.meta = meta;
  }
  return err;
}

function normalizeDownloadErrorCode(errorOrCode) {
  const rawCode =
    typeof errorOrCode === 'string'
      ? errorOrCode
      : typeof errorOrCode?.code === 'string'
        ? errorOrCode.code
        : typeof errorOrCode?.cause?.code === 'string'
          ? errorOrCode.cause.code
          : '';
  switch (rawCode) {
    case 'CHECKSUM_MISMATCH':
    case 'DOWNLOAD_INTERRUPTED':
    case 'AUTH_REQUIRED_FOR_RETRY':
    case 'DOWNLOAD_DIR_UNWRITABLE':
    case 'DOWNLOAD_DIR_INVALID':
    case 'DOWNLOAD_DIR_MISSING':
    case 'DISK_FULL':
    case 'PERMISSION_DENIED':
    case 'NETWORK_ERROR':
    case 'HTTP_ERROR':
    case 'FILE_NOT_FOUND':
    case 'INVALID_DOWNLOAD_URL':
    case 'TASK_BUSY':
    case 'TASK_NOT_FOUND':
    case 'TIMEOUT':
    case 'FILE_TOO_LARGE':
    case 'MANIFEST_TOO_LARGE':
      return rawCode;
    case 'DIR_PATH_REQUIRED':
    case 'DIR_PATH_INVALID':
      return 'DOWNLOAD_DIR_INVALID';
    case 'DIR_NOT_WRITABLE':
    case 'DIR_SAVE_FAILED':
    case 'DIR_RESET_FAILED':
      return 'DOWNLOAD_DIR_UNWRITABLE';
    case 'INVALID_URL':
    case 'INVALID_REQUEST':
    case 'AUTH_HTTPS_REQUIRED':
    case 'AUTH_HOST_UNTRUSTED':
    case 'AUTH_REDIRECT_NON_HTTPS':
      return 'INVALID_DOWNLOAD_URL';
    case 'ENOSPC':
      return 'DISK_FULL';
    case 'EACCES':
    case 'EPERM':
    case 'EROFS':
      return 'PERMISSION_DENIED';
    case 'ENOENT':
      return 'DOWNLOAD_DIR_MISSING';
    case 'ETIMEDOUT':
    case 'UND_ERR_CONNECT_TIMEOUT':
    case 'UND_ERR_HEADERS_TIMEOUT':
    case 'UND_ERR_BODY_TIMEOUT':
      return 'TIMEOUT';
    case 'ECONNRESET':
    case 'ECONNREFUSED':
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
    case 'EPIPE':
    case 'UND_ERR_SOCKET':
      return 'NETWORK_ERROR';
    default:
      if (errorOrCode instanceof TypeError) {
        return 'NETWORK_ERROR';
      }
      return rawCode || 'DOWNLOAD_FAILED';
  }
}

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

function readPersistedHistory(historyPath) {
  if (typeof historyPath !== 'string' || !historyPath.trim()) return [];
  try {
    if (!fs.existsSync(historyPath)) return [];
    const parsed = JSON.parse(fs.readFileSync(historyPath, 'utf8'));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item) => item && typeof item === 'object' && typeof item.id === 'string');
  } catch {
    return [];
  }
}

function writePersistedHistory(historyPath, serializedTasks) {
  if (typeof historyPath !== 'string' || !historyPath.trim()) return;
  try {
    fs.mkdirSync(path.dirname(historyPath), { recursive: true });
    // Strip any accidental secret fields before writing to disk.
    const sanitized = serializedTasks.slice(0, MAX_TASK_HISTORY).map((item) => ({
      id: item.id,
      key: item.key,
      url: item.url,
      fileName: item.fileName,
      repoFullName: item.repoFullName,
      tagName: item.tagName,
      status: item.status,
      receivedBytes: item.receivedBytes,
      totalBytes: item.totalBytes,
      speedBytesPerSec: 0,
      filePath: item.filePath,
      sha256: item.sha256,
      expectedSha256: item.expectedSha256,
      checksumStatus: item.checksumStatus,
      checksumFetchFailed: Boolean(item.checksumFetchFailed),
      requiresAuth: Boolean(item.requiresAuth),
      error: item.error,
      errorCode: item.errorCode ?? null,
      errorMeta: item.errorMeta ?? null,
      startedAt: item.startedAt,
      updatedAt: item.updatedAt,
    }));
    const tempPath = `${historyPath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tempPath, JSON.stringify(sanitized, null, 2), 'utf8');
    fs.renameSync(tempPath, historyPath);
  } catch {
    // History persistence must never break active download flows
  }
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
  historyPath,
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

  function persistHistory() {
    if (!historyPath) return;
    writePersistedHistory(historyPath, list());
  }

  // Hydrate persisted download history on startup (silently degrade if corrupt/missing)
  const initialHistory = readPersistedHistory(historyPath);
  let historyMutatedOnLoad = false;
  for (const item of initialHistory.slice(0, MAX_TASK_HISTORY)) {
    const wasDownloading = item.status === 'downloading';
    if (wasDownloading) historyMutatedOnLoad = true;
    const restoredTask = {
      id: item.id,
      key: typeof item.key === 'string' && item.key ? item.key : String(item.url || item.id),
      url: typeof item.url === 'string' ? item.url : '',
      fileName: typeof item.fileName === 'string' ? item.fileName : '',
      repoFullName: typeof item.repoFullName === 'string' ? item.repoFullName : '',
      tagName: typeof item.tagName === 'string' ? item.tagName : '',
      status: wasDownloading
        ? 'failed'
        : item.status === 'completed' || item.status === 'failed' || item.status === 'canceled'
          ? item.status
          : 'failed',
      receivedBytes: Number.isFinite(item.receivedBytes) ? item.receivedBytes : 0,
      totalBytes: Number.isFinite(item.totalBytes) ? item.totalBytes : 0,
      speedBytesPerSec: 0,
      filePath: typeof item.filePath === 'string' ? item.filePath : '',
      sha256: typeof item.sha256 === 'string' ? item.sha256 : null,
      expectedSha256: normalizeExpectedSha256(item.expectedSha256),
      checksumStatus:
        item.checksumStatus === 'verified' ||
        item.checksumStatus === 'mismatch' ||
        item.checksumStatus === 'fetch_failed'
          ? item.checksumStatus
          : 'unverified',
      checksumFetchFailed: Boolean(item.checksumFetchFailed),
      requiresAuth: Boolean(item.requiresAuth),
      error: wasDownloading
        ? 'Download interrupted when application closed'
        : typeof item.error === 'string'
          ? item.error
          : null,
      errorCode: wasDownloading
        ? 'DOWNLOAD_INTERRUPTED'
        : typeof item.errorCode === 'string'
          ? item.errorCode
          : null,
      errorMeta:
        !wasDownloading && item.errorMeta && typeof item.errorMeta === 'object'
          ? item.errorMeta
          : null,
      startedAt: Number.isFinite(item.startedAt) ? item.startedAt : Date.now(),
      updatedAt: Number.isFinite(item.updatedAt) ? item.updatedAt : Date.now(),
    };
    tasks.set(restoredTask.id, restoredTask);
    if (restoredTask.url) {
      startPayloads.set(restoredTask.id, {
        url: restoredTask.url,
        fileName: restoredTask.fileName,
        key: restoredTask.key,
        size: restoredTask.totalBytes,
        repoFullName: restoredTask.repoFullName,
        tagName: restoredTask.tagName,
        requiresAuth: restoredTask.requiresAuth,
        expectedSha256: restoredTask.expectedSha256 ?? undefined,
        checksumFetchFailed: restoredTask.checksumFetchFailed,
      });
    }
  }
  if (historyMutatedOnLoad) {
    persistHistory();
  }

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
      return {
        success: false,
        code: 'DIR_PATH_REQUIRED',
        errorCode: 'DOWNLOAD_DIR_INVALID',
        error: 'Download directory path is required',
        ...getDownloadDir(),
      };
    }
    const trimmed = dirPath.trim();
    if (trimmed.includes('\0') || !path.isAbsolute(trimmed)) {
      return {
        success: false,
        code: 'DIR_PATH_INVALID',
        errorCode: 'DOWNLOAD_DIR_INVALID',
        error: 'Download directory must be an absolute path without null bytes',
        ...getDownloadDir(),
      };
    }
    const resolved = path.resolve(trimmed);
    if (!ensureWritableDirectory(resolved)) {
      return {
        success: false,
        code: 'DIR_NOT_WRITABLE',
        errorCode: 'DOWNLOAD_DIR_UNWRITABLE',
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
      const fsCode = typeof error?.code === 'string' ? error.code : '';
      const errorCode =
        fsCode === 'ENOSPC' || fsCode === 'EACCES' || fsCode === 'EPERM' || fsCode === 'EROFS'
          ? normalizeDownloadErrorCode(fsCode)
          : 'DOWNLOAD_DIR_UNWRITABLE';
      return {
        success: false,
        code: 'DIR_SAVE_FAILED',
        errorCode,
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
      const fsCode = typeof error?.code === 'string' ? error.code : '';
      const errorCode =
        fsCode === 'ENOSPC' || fsCode === 'EACCES' || fsCode === 'EPERM' || fsCode === 'EROFS'
          ? normalizeDownloadErrorCode(fsCode)
          : 'DOWNLOAD_DIR_UNWRITABLE';
      return {
        success: false,
        code: 'DIR_RESET_FAILED',
        errorCode,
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
      checksumFetchFailed: Boolean(task.checksumFetchFailed),
      requiresAuth: Boolean(task.requiresAuth),
      error: task.error,
      errorCode: task.errorCode ?? null,
      errorMeta: task.errorMeta ?? null,
      startedAt: task.startedAt,
      updatedAt: task.updatedAt,
    };
  }

  function getActiveDownloadCount() {
    let count = 0;
    for (const task of tasks.values()) {
      if (task.status === 'downloading') count += 1;
    }
    return count;
  }

  function hasActiveDownloads() {
    return getActiveDownloadCount() > 0;
  }

  async function fetchChecksumManifest(request) {
    if (!request || typeof request !== 'object') {
      return {
        success: false,
        code: 'INVALID_REQUEST',
        errorCode: 'INVALID_DOWNLOAD_URL',
        error: 'Invalid checksum manifest request',
      };
    }
    const url = typeof request.url === 'string' ? request.url.trim() : '';
    if (!isSafeHttpDownloadUrl(url)) {
      return {
        success: false,
        code: 'INVALID_URL',
        errorCode: 'INVALID_DOWNLOAD_URL',
        error: 'Invalid checksum manifest URL',
      };
    }
    const maxBytes =
      typeof request.maxBytes === 'number' && request.maxBytes > 0
        ? Math.min(Math.floor(request.maxBytes), CHECKSUM_MANIFEST_MAX_BYTES)
        : CHECKSUM_MANIFEST_MAX_BYTES;
    const timeoutMs =
      typeof request.timeoutMs === 'number' && request.timeoutMs > 0
        ? Math.min(Math.floor(request.timeoutMs), 15_000)
        : CHECKSUM_MANIFEST_TIMEOUT_MS;

    const headers = {};
    const hasAuthToken = typeof request.authToken === 'string' && request.authToken.length > 0;
    if (hasAuthToken && isAllowedGitHubAuthUrl(url)) {
      headers.Authorization = `Bearer ${request.authToken}`;
      headers.Accept = 'application/octet-stream';
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const safeRedirectFetch = async (targetUrl, fetchOptions) => {
        if (hasAuthToken && headers.Authorization && new URL(targetUrl).protocol !== 'https:') {
          throw createCodedError(
            'AUTH_REDIRECT_NON_HTTPS',
            'Authenticated checksum manifest redirect to non-HTTPS URL blocked',
          );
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

      const response = await followRedirectsManually(safeRedirectFetch, url, {
        signal: controller.signal,
        headers,
      });

      if (!response.ok) {
        try {
          await response.body?.cancel?.();
        } catch {
          /* ignore */
        }
        return {
          success: false,
          code: 'HTTP_ERROR',
          errorCode: 'HTTP_ERROR',
          errorMeta: { status: response.status },
          httpStatus: response.status,
          error: `HTTP ${response.status}`,
        };
      }

      const contentLengthHeader =
        typeof response.headers?.get === 'function' ? response.headers.get('content-length') : null;
      const parsedLength = contentLengthHeader ? Number(contentLengthHeader) : 0;
      if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
        try {
          await response.body?.cancel?.();
        } catch {
          /* ignore */
        }
        return {
          success: false,
          code: 'MANIFEST_TOO_LARGE',
          errorCode: 'MANIFEST_TOO_LARGE',
          error: 'Checksum manifest exceeded maximum allowed size',
        };
      }

      if (!response.body) {
        return { success: true, text: '' };
      }

      const reader = response.body.getReader();
      const chunks = [];
      let totalBytes = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => {});
            return {
              success: false,
              code: 'MANIFEST_TOO_LARGE',
              errorCode: 'MANIFEST_TOO_LARGE',
              error: 'Checksum manifest exceeded maximum allowed size',
            };
          }
          chunks.push(Buffer.from(value));
        }
      } finally {
        reader.releaseLock();
      }

      const text = Buffer.concat(chunks, totalBytes).toString('utf8');
      return { success: true, text };
    } catch (error) {
      const timedOut =
        controller.signal.aborted ||
        (error instanceof Error && (error.name === 'AbortError' || error.code === 'ABORT_ERR'));
      const rawCode = timedOut
        ? 'TIMEOUT'
        : typeof error?.code === 'string'
          ? error.code
          : 'NETWORK_ERROR';
      return {
        success: false,
        code: rawCode,
        errorCode: timedOut ? 'TIMEOUT' : normalizeDownloadErrorCode(error || rawCode),
        error: error instanceof Error ? error.message : 'Checksum manifest fetch failed',
      };
    } finally {
      clearTimeout(timer);
    }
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
          throw createCodedError(
            'AUTH_HOST_UNTRUSTED',
            'Authenticated downloads are restricted to trusted GitHub HTTPS hosts',
          );
        }
        headers.Authorization = `Bearer ${payload.authToken}`;
        headers.Accept = 'application/octet-stream';
      }

      const safeRedirectFetch = async (targetUrl, fetchOptions) => {
        if (hasAuthToken && new URL(targetUrl).protocol !== 'https:') {
          throw createCodedError(
            'AUTH_REDIRECT_NON_HTTPS',
            'Authenticated download redirect to non-HTTPS URL blocked',
          );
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
        throw createCodedError('HTTP_ERROR', `HTTP ${response.status}`, {
          status: response.status,
        });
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
            callback(
              createCodedError(
                'FILE_TOO_LARGE',
                'Downloaded asset exceeded the maximum allowed size',
              ),
            );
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
          throw createCodedError('CHECKSUM_MISMATCH', 'SHA-256 checksum mismatch');
        }
        task.checksumStatus = 'verified';
      } else {
        task.checksumStatus = payload.checksumFetchFailed ? 'fetch_failed' : 'unverified';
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
      task.errorCode = null;
      task.errorMeta = null;
      task.updatedAt = Date.now();
      persistHistory();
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
      task.errorCode = aborted ? null : normalizeDownloadErrorCode(error);
      task.errorMeta = aborted
        ? null
        : error?.meta && typeof error.meta === 'object'
          ? error.meta
          : null;
      task.updatedAt = Date.now();
      persistHistory();
      emitUpdate(true);
    } finally {
      if (controllers.get(taskId) === controller) {
        controllers.delete(taskId);
      }
      trimHistory();
      persistHistory();
    }
  }

  async function start(request, ownerWindow) {
    if (!request || typeof request !== 'object') {
      return {
        success: false,
        code: 'INVALID_REQUEST',
        errorCode: 'INVALID_DOWNLOAD_URL',
        error: 'Invalid download request',
      };
    }
    const url = typeof request.url === 'string' ? request.url.trim() : '';
    if (!isSafeHttpDownloadUrl(url)) {
      return {
        success: false,
        code: 'INVALID_URL',
        errorCode: 'INVALID_DOWNLOAD_URL',
        error: 'Invalid download URL',
      };
    }
    const hasAuthToken = typeof request.authToken === 'string' && request.authToken.length > 0;
    if (hasAuthToken) {
      if (new URL(url).protocol !== 'https:') {
        return {
          success: false,
          code: 'AUTH_HTTPS_REQUIRED',
          errorCode: 'INVALID_DOWNLOAD_URL',
          error: 'Authenticated downloads require an HTTPS URL',
        };
      }
      if (!isAllowedGitHubAuthUrl(url)) {
        return {
          success: false,
          code: 'AUTH_HOST_UNTRUSTED',
          errorCode: 'INVALID_DOWNLOAD_URL',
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
    const checksumFetchFailed = Boolean(request.checksumFetchFailed);
    const payload = {
      url,
      fileName: path.basename(destinationPath),
      key,
      size: totalBytes,
      repoFullName: typeof request.repoFullName === 'string' ? request.repoFullName : '',
      tagName: typeof request.tagName === 'string' ? request.tagName : '',
      authToken: hasAuthToken ? request.authToken : undefined,
      requiresAuth: hasAuthToken,
      expectedSha256: normalizedExpectedSha256 ?? undefined,
      checksumFetchFailed,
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
      checksumStatus: checksumFetchFailed ? 'fetch_failed' : 'unverified',
      checksumFetchFailed,
      requiresAuth: hasAuthToken,
      error: null,
      errorCode: null,
      errorMeta: null,
      startedAt: now,
      updatedAt: now,
    };

    tasks.set(id, task);
    startPayloads.set(id, payload);
    persistHistory();
    emitUpdate(true);

    // Run streaming download in background without blocking IPC response
    void executeDownload(id, payload, destinationPath);
    return { success: true, task: serializeTask(task) };
  }

  function cancel(taskId) {
    const task = tasks.get(taskId);
    if (!task) {
      return {
        success: false,
        code: 'TASK_NOT_FOUND',
        errorCode: 'TASK_NOT_FOUND',
        error: 'Download task not found',
      };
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
      persistHistory();
      emitUpdate(true);
    }
    return { success: true };
  }

  function retry(taskId, options) {
    const task = tasks.get(taskId);
    const payload = startPayloads.get(taskId);
    if (!task || !payload) {
      return {
        success: false,
        code: 'TASK_NOT_FOUND',
        errorCode: 'TASK_NOT_FOUND',
        error: 'Download task not found',
      };
    }
    if (task.status === 'downloading') {
      return { success: true, task: serializeTask(task) };
    }
    const freshAuthToken =
      typeof options?.authToken === 'string' && options.authToken.length > 0
        ? options.authToken
        : payload.authToken;
    if (payload.requiresAuth && !freshAuthToken) {
      return {
        success: false,
        code: 'AUTH_REQUIRED_FOR_RETRY',
        errorCode: 'AUTH_REQUIRED_FOR_RETRY',
        error: 'Authentication token is required to retry this private download',
      };
    }
    const hasExpectedOverride =
      options &&
      typeof options === 'object' &&
      Object.prototype.hasOwnProperty.call(options, 'expectedSha256');
    const nextExpectedSha256 = hasExpectedOverride
      ? normalizeExpectedSha256(options.expectedSha256)
      : normalizeExpectedSha256(payload.expectedSha256);
    const nextChecksumFetchFailed =
      typeof options?.checksumFetchFailed === 'boolean'
        ? options.checksumFetchFailed
        : Boolean(payload.checksumFetchFailed);

    const retryPayload = {
      ...payload,
      ...(freshAuthToken ? { authToken: freshAuthToken } : {}),
      expectedSha256: nextExpectedSha256 ?? undefined,
      checksumFetchFailed: nextChecksumFetchFailed,
    };
    startPayloads.set(taskId, retryPayload);
    const fallbackDir = resolveDownloadDir();
    const canReuseOriginalDir = Boolean(
      task.filePath && isExistingWritableDirectory(path.dirname(task.filePath)),
    );
    const targetDir = canReuseOriginalDir ? path.dirname(task.filePath) : fallbackDir;
    fs.mkdirSync(targetDir, { recursive: true });
    const destinationPath =
      canReuseOriginalDir && !fs.existsSync(task.filePath)
        ? task.filePath
        : resolveUniqueFilePath(targetDir, retryPayload.fileName || task.fileName);

    const now = Date.now();
    task.status = 'downloading';
    task.receivedBytes = 0;
    task.speedBytesPerSec = 0;
    task.filePath = destinationPath;
    task.fileName = path.basename(destinationPath);
    task.sha256 = null;
    task.expectedSha256 = nextExpectedSha256;
    task.checksumFetchFailed = nextChecksumFetchFailed;
    task.checksumStatus = nextChecksumFetchFailed ? 'fetch_failed' : 'unverified';
    task.error = null;
    task.errorCode = null;
    task.errorMeta = null;
    task.startedAt = now;
    task.updatedAt = now;
    persistHistory();
    emitUpdate(true);

    void executeDownload(taskId, retryPayload, destinationPath);
    return { success: true, task: serializeTask(task) };
  }

  function updateChecksum(taskId, payload) {
    const task = tasks.get(taskId);
    if (!task) {
      return {
        success: false,
        code: 'TASK_NOT_FOUND',
        errorCode: 'TASK_NOT_FOUND',
        error: 'Download task not found',
      };
    }
    const nextExpectedSha256 = normalizeExpectedSha256(payload?.expectedSha256);
    const nextChecksumFetchFailed = Boolean(payload?.checksumFetchFailed);
    const existingPayload = startPayloads.get(taskId);
    if (existingPayload) {
      existingPayload.expectedSha256 = nextExpectedSha256 ?? undefined;
      existingPayload.checksumFetchFailed = nextChecksumFetchFailed;
    }

    task.expectedSha256 = nextExpectedSha256;
    task.checksumFetchFailed = nextChecksumFetchFailed;

    if (task.status === 'completed') {
      if (nextExpectedSha256 && task.sha256) {
        if (nextExpectedSha256 === task.sha256) {
          task.checksumStatus = 'verified';
          task.checksumFetchFailed = false;
          task.error = null;
          task.errorCode = null;
          task.errorMeta = null;
        } else {
          task.checksumStatus = 'mismatch';
          task.checksumFetchFailed = false;
          task.status = 'failed';
          task.error = 'SHA-256 checksum mismatch';
          task.errorCode = 'CHECKSUM_MISMATCH';
          task.errorMeta = null;
        }
      } else {
        task.checksumStatus = nextChecksumFetchFailed ? 'fetch_failed' : 'unverified';
      }
    } else if (task.status === 'downloading') {
      task.checksumStatus = nextChecksumFetchFailed ? 'fetch_failed' : 'unverified';
    }

    task.updatedAt = Date.now();
    persistHistory();
    emitUpdate(true);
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
    if (removed > 0) {
      persistHistory();
      emitUpdate(true);
    }
    return { success: true, removed };
  }

  function revealInFolder(taskId) {
    const task = tasks.get(taskId);
    if (!task || !task.filePath) {
      return {
        success: false,
        code: 'TASK_NOT_FOUND',
        errorCode: 'TASK_NOT_FOUND',
        error: 'Download task not found',
      };
    }
    if (!fs.existsSync(task.filePath)) {
      if (task.status === 'completed') {
        tasks.delete(taskId);
        startPayloads.delete(taskId);
        persistHistory();
        emitUpdate(true);
      }
      return {
        success: false,
        code: 'FILE_NOT_FOUND',
        errorCode: 'FILE_NOT_FOUND',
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
    for (const [taskId, controller] of controllers.entries()) {
      controller.abort();
      const task = tasks.get(taskId);
      if (task && task.status === 'downloading') {
        task.status = 'failed';
        task.speedBytesPerSec = 0;
        task.error = 'Download interrupted when application closed';
        task.errorCode = 'DOWNLOAD_INTERRUPTED';
        task.errorMeta = null;
        task.updatedAt = Date.now();
      }
    }
    controllers.clear();
    persistHistory();
  }

  return {
    start,
    cancel,
    retry,
    updateChecksum,
    list,
    clearCompleted,
    revealInFolder,
    getDownloadDir,
    setDownloadDir,
    resetDownloadDir,
    fetchChecksumManifest,
    getActiveDownloadCount,
    hasActiveDownloads,
    dispose,
  };
}

module.exports = {
  createReleaseDownloader,
  isAllowedGitHubAuthUrl,
  isSafeHttpDownloadUrl,
  normalizeDownloadErrorCode,
  resolveUniqueFilePath,
};

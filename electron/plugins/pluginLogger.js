'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MAX_LOG_BYTES = 1024 * 1024;
const MAX_LOG_MESSAGE_LENGTH = 4000;
const SENSITIVE_KEY_RE = /(?:authorization|api[-_]?key|token|secret|password|credential)/i;
const TOKEN_RE = /(?:Bearer\s+)[^\s"']+|(?:gh[pousr]_|github_pat_|sk-)[A-Za-z0-9_-]+/gi;

function sanitizeText(value) {
  return String(value).slice(0, MAX_LOG_MESSAGE_LENGTH).replace(TOKEN_RE, '[REDACTED]');
}

function sanitizeMetadata(value, depth = 0) {
  if (depth > 4) return '[TRUNCATED]';
  if (Array.isArray(value))
    return value.slice(0, 50).map((item) => sanitizeMetadata(item, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .slice(0, 100)
        .map(([key, item]) => [
          key,
          SENSITIVE_KEY_RE.test(key) ? '[REDACTED]' : sanitizeMetadata(item, depth + 1),
        ]),
    );
  }
  return typeof value === 'string' ? sanitizeText(value) : value;
}

function createPluginLogger({ logsRoot, pluginId }) {
  const logPath = path.join(path.resolve(logsRoot), `${pluginId}.log`);
  const rotatedPath = `${logPath}.1`;
  const dirPath = path.dirname(logPath);

  let initialized = false;
  let currentFileSize = 0;
  let rotationGen = 0;
  const pendingQueue = [];
  let drainScheduled = false;
  let writeChain = Promise.resolve();

  async function ensureInitializedAsync() {
    if (initialized) return true;
    try {
      await fs.promises.mkdir(dirPath, { recursive: true });
      if (!initialized) {
        let size = 0;
        try {
          size = (await fs.promises.stat(logPath)).size;
        } catch {
          size = 0;
        }
        // Re-check after awaits: flushSync() may have initialized state synchronously.
        if (!initialized) {
          currentFileSize = size;
          initialized = true;
        }
      }
      return true;
    } catch {
      return initialized;
    }
  }

  function ensureInitializedSync() {
    if (initialized) return true;
    try {
      fs.mkdirSync(dirPath, { recursive: true });
      let size = 0;
      try {
        size = fs.statSync(logPath).size;
      } catch {
        size = 0;
      }
      currentFileSize = size;
      initialized = true;
      return true;
    } catch {
      return false;
    }
  }

  async function rotateAsync() {
    const gen = rotationGen;
    try {
      await fs.promises.unlink(rotatedPath);
    } catch {
      /* ignore */
    }
    // Re-check after await: flushSync() may have already rotated and appended new entries.
    if (gen !== rotationGen || pendingQueue.length === 0 || currentFileSize === 0) return;
    try {
      await fs.promises.rename(logPath, rotatedPath);
    } catch {
      /* ignore */
    }
    if (gen === rotationGen) {
      rotationGen += 1;
      currentFileSize = 0;
    }
  }

  function rotateSync() {
    try {
      fs.unlinkSync(rotatedPath);
    } catch {
      /* ignore */
    }
    try {
      fs.renameSync(logPath, rotatedPath);
    } catch {
      /* ignore */
    }
    rotationGen += 1;
    currentFileSize = 0;
  }

  function spliceFittingBatch() {
    let count = 0;
    let batchBytes = 0;
    while (count < pendingQueue.length) {
      const nextBytes = pendingQueue[count].bytes;
      if (count > 0 && currentFileSize + batchBytes + nextBytes > MAX_LOG_BYTES) break;
      batchBytes += nextBytes;
      count += 1;
    }
    const items = pendingQueue.splice(0, count);
    return {
      payload: items.map((item) => item.line).join(''),
      bytes: batchBytes,
    };
  }

  async function drainQueueAsync() {
    while (pendingQueue.length > 0) {
      const ready = await ensureInitializedAsync();
      if (pendingQueue.length === 0) break;
      if (!ready) {
        pendingQueue.splice(0, pendingQueue.length);
        break;
      }

      if (currentFileSize > 0 && currentFileSize + pendingQueue[0].bytes > MAX_LOG_BYTES) {
        await rotateAsync();
        if (pendingQueue.length === 0) break;
      }

      const { payload, bytes } = spliceFittingBatch();
      if (!payload) break;
      try {
        await fs.promises.appendFile(logPath, payload, { encoding: 'utf8', mode: 0o600 });
        currentFileSize += bytes;
      } catch {
        // Disk errors must never throw or break plugin execution.
      }
    }
  }

  function drainQueueSync() {
    while (pendingQueue.length > 0) {
      if (!ensureInitializedSync()) {
        pendingQueue.splice(0, pendingQueue.length);
        return;
      }

      if (currentFileSize > 0 && currentFileSize + pendingQueue[0].bytes > MAX_LOG_BYTES) {
        rotateSync();
      }

      const { payload, bytes } = spliceFittingBatch();
      if (!payload) return;
      try {
        fs.appendFileSync(logPath, payload, { encoding: 'utf8', mode: 0o600 });
        currentFileSize += bytes;
      } catch {
        // Disk errors must never throw or block shutdown.
      }
    }
  }

  function scheduleDrain() {
    if (drainScheduled) return;
    drainScheduled = true;
    writeChain = writeChain
      .then(() => {
        drainScheduled = false;
        return drainQueueAsync();
      })
      .catch(() => {
        drainScheduled = false;
      });
  }

  return {
    log(level, message, metadata) {
      try {
        const normalizedLevel = ['debug', 'info', 'warning', 'error'].includes(level)
          ? level
          : 'info';
        const entry = {
          at: new Date().toISOString(),
          level: normalizedLevel,
          message: sanitizeText(message),
          ...(metadata === undefined ? {} : { metadata: sanitizeMetadata(metadata) }),
        };
        const line = `${JSON.stringify(entry)}\n`;
        const bytes = Buffer.byteLength(line, 'utf8');
        pendingQueue.push({ line, bytes });
        scheduleDrain();
      } catch {
        // Logging must never throw or break plugin execution.
      }
    },
    async flush() {
      while (pendingQueue.length > 0 || drainScheduled) {
        if (pendingQueue.length > 0 && !drainScheduled) scheduleDrain();
        await writeChain;
      }
      await writeChain;
    },
    flushSync() {
      try {
        drainQueueSync();
      } catch {
        // Synchronous flush must never throw or block shutdown.
      }
    },
  };
}

/**
 * Deletes the log file and its rotated copy of an uninstalled plugin.
 * Missing files are not an error; returns false when a file could not be removed.
 */
function removePluginLogs({ logsRoot, pluginId }) {
  if (typeof logsRoot !== 'string' || !/^[a-z0-9]+(?:[.-][a-z0-9]+)+$/.test(pluginId)) {
    throw new TypeError('Plugin logs require a logs root and valid plugin id');
  }
  const logPath = path.join(path.resolve(logsRoot), `${pluginId}.log`);
  let removed = true;
  for (const target of [logPath, `${logPath}.1`]) {
    if (!fs.existsSync(target)) continue;
    try {
      fs.rmSync(target, { force: true });
    } catch {
      removed = false;
    }
  }
  return removed;
}

module.exports = {
  MAX_LOG_BYTES,
  createPluginLogger,
  removePluginLogs,
  sanitizeMetadata,
  sanitizeText,
};

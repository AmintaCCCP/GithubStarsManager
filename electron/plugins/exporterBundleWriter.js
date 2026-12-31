'use strict';

const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {
  MAX_EXPORTER_BUNDLE_BYTES,
  protocolError,
  validateExporterFiles,
} = require('./pluginProtocol');

const GSM_AUTO_START = '<!-- GSM:AUTO-START -->';
const GSM_AUTO_END = '<!-- GSM:AUTO-END -->';
const DEFAULT_EXPORTER_CONCURRENCY = 16;
const EVENT_LOOP_YIELD_BATCH = 500;

function yieldToEventLoop() {
  return new Promise((resolve) => setImmediate(resolve));
}

function isPathInsideRoot(rootDir, candidatePath, pathModule = path) {
  const relative = pathModule.relative(rootDir, candidatePath);
  if (!relative) return true;
  return !relative.startsWith('..') && !pathModule.isAbsolute(relative);
}

/**
 * A file may only be overwritten when a managed exporter created it: either it
 * carries both auto-section markers or `gsm_managed: true` frontmatter.
 */
function isManagedExportContent(content) {
  if (content.includes(GSM_AUTO_START) && content.includes(GSM_AUTO_END)) {
    return true;
  }
  const frontmatter = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  return Boolean(frontmatter && /^\s*gsm_managed:\s*['"]?true['"]?\s*$/m.test(frontmatter[1]));
}

/**
 * Preserve manual notes appended after the previous auto-managed block.
 */
function preserveManualSuffix(existingContent, nextContent) {
  const nextEndIndex = nextContent.indexOf(GSM_AUTO_END);
  if (nextEndIndex === -1) return nextContent;
  const existingEndIndex = existingContent.indexOf(GSM_AUTO_END);
  if (existingEndIndex === -1) return nextContent;
  const suffix = existingContent.slice(existingEndIndex + GSM_AUTO_END.length);
  if (!suffix) return nextContent;
  const insertAt = nextEndIndex + GSM_AUTO_END.length;
  return `${nextContent.slice(0, insertAt)}${suffix}${nextContent.slice(insertAt)}`;
}

async function assertSafeFinalPath(fsp, finalPath, relativePath) {
  let lstat;
  try {
    lstat = await fsp.lstat(finalPath);
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
  if (lstat.isSymbolicLink() || !lstat.isFile()) {
    throw protocolError(
      'PLUGIN_EXPORT_UNSAFE_PATH',
      `Refusing to overwrite symbolic link or non-regular file: ${relativePath}`,
    );
  }
  return lstat;
}

async function runWithConcurrency(items, concurrency, worker) {
  const limit = Math.max(1, Math.min(concurrency, items.length || 1));
  let nextIndex = 0;
  let firstError = null;

  const workers = Array.from({ length: limit }, async () => {
    while (nextIndex < items.length && !firstError) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      try {
        await worker(items[currentIndex], currentIndex);
      } catch (error) {
        if (!firstError) firstError = error;
        return;
      }
    }
  });

  await Promise.all(workers);
  if (firstError) throw firstError;
}

/**
 * Validate an exporter multi-file payload before touching disk.
 * @param {unknown} files
 * @returns {Array<{ relativePath: string, content: string }>}
 */
function validateExporterBundleFiles(files) {
  return validateExporterFiles(files, {
    emptyCode: 'PLUGIN_EXPORT_BUNDLE_EMPTY',
    emptyMessage: 'Exporter bundle files must not be empty',
  });
}

/**
 * Safely write a validated multi-file exporter bundle into a user-selected directory.
 * Rejects path traversal and symlink escapes at every directory and file segment.
 * Uses asynchronous fs.promises I/O with bounded concurrency and per-export directory caching
 * so large exports never block the Electron main-process event loop.
 *
 * @param {{ targetDir: string, files: unknown, fsModule?: typeof fs, pathModule?: typeof path, concurrency?: number, allowUnmanagedOverwrite?: boolean }} options
 * @returns {Promise<{ targetDir: string, fileCount: number, totalBytes: number }>}
 */
async function writeExporterBundleToDirectory({
  targetDir,
  files,
  fsModule = fs,
  pathModule = path,
  concurrency = DEFAULT_EXPORTER_CONCURRENCY,
  allowUnmanagedOverwrite = false,
}) {
  if (typeof targetDir !== 'string' || !targetDir.trim()) {
    throw protocolError('PLUGIN_EXPORT_INVALID_DIR', 'Target directory must be a non-empty string');
  }

  const validatedFiles = validateExporterBundleFiles(files);
  const fsp = fsModule.promises || fs.promises;

  let realTargetDir;
  try {
    realTargetDir = await fsp.realpath(targetDir);
  } catch {
    throw protocolError('PLUGIN_EXPORT_INVALID_DIR', 'Target directory does not exist');
  }

  const rootStat = await fsp.stat(realTargetDir);
  if (!rootStat.isDirectory()) {
    throw protocolError('PLUGIN_EXPORT_INVALID_DIR', 'Target path is not a directory');
  }

  const effectiveConcurrency = Math.max(
    1,
    Math.min(32, Math.floor(concurrency) || DEFAULT_EXPORTER_CONCURRENCY),
  );

  // Deduplicated directory segment validation cache for Phase 1.
  const validatedSegmentPromises = new Map();
  function validateParentSegmentOnce(dirPath, relativePath) {
    let pending = validatedSegmentPromises.get(dirPath);
    if (!pending) {
      pending = (async () => {
        if (!isPathInsideRoot(realTargetDir, dirPath, pathModule)) {
          throw protocolError(
            'PLUGIN_EXPORT_UNSAFE_PATH',
            `Unsafe export path outside target directory: ${relativePath}`,
          );
        }
        try {
          const lstat = await fsp.lstat(dirPath);
          if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
            throw protocolError(
              'PLUGIN_EXPORT_UNSAFE_PATH',
              `Refusing to traverse symbolic link or non-directory: ${relativePath}`,
            );
          }
        } catch (error) {
          if (error && error.code === 'ENOENT') return;
          throw error;
        }
      })();
      validatedSegmentPromises.set(dirPath, pending);
    }
    return pending;
  }

  // First pass: validate every destination path, parent segment, and overwrite
  // eligibility before writing any file so conflicts never leave partial output.
  const writePlan = new Array(validatedFiles.length);
  await runWithConcurrency(validatedFiles, effectiveConcurrency, async (file, index) => {
    if (index > 0 && index % EVENT_LOOP_YIELD_BATCH === 0) {
      await yieldToEventLoop();
    }

    const segments = file.relativePath.split('/');
    const parentSegments = segments.slice(0, -1);
    const fileName = segments[segments.length - 1];

    let cursorDir = realTargetDir;
    for (const seg of parentSegments) {
      const nextDir = pathModule.join(cursorDir, seg);
      await validateParentSegmentOnce(nextDir, file.relativePath);
      cursorDir = nextDir;
    }

    const finalPath = pathModule.join(cursorDir, fileName);
    if (!isPathInsideRoot(realTargetDir, finalPath, pathModule)) {
      throw protocolError(
        'PLUGIN_EXPORT_UNSAFE_PATH',
        `Unsafe export file path outside target directory: ${file.relativePath}`,
      );
    }

    let nextContent = file.content;
    let existingMode = null;
    const existingStat = await assertSafeFinalPath(fsp, finalPath, file.relativePath);
    if (existingStat) {
      if (existingStat.size > MAX_EXPORTER_BUNDLE_BYTES) {
        throw protocolError(
          'PLUGIN_EXPORT_OVERWRITE_BLOCKED',
          `Refusing to overwrite existing unmanaged file: ${file.relativePath}`,
        );
      }
      const existingContent = await fsp.readFile(finalPath, 'utf8');
      if (!isManagedExportContent(existingContent)) {
        if (!allowUnmanagedOverwrite) {
          throw protocolError(
            'PLUGIN_EXPORT_OVERWRITE_BLOCKED',
            `Refusing to overwrite existing unmanaged file: ${file.relativePath}`,
          );
        }
      } else {
        nextContent = preserveManualSuffix(existingContent, file.content);
      }
      existingMode = existingStat.mode & 0o777;
    }

    writePlan[index] = {
      parentSegments,
      parentDir: cursorDir,
      finalPath,
      relativePath: file.relativePath,
      content: nextContent,
      existingMode,
    };
  });

  // Deduplicated directory creation & verification cache for Phase 2.
  const ensuredDirPromises = new Map();
  function ensureDirectorySegmentOnce(dirPath, relativePath) {
    let pending = ensuredDirPromises.get(dirPath);
    if (!pending) {
      pending = (async () => {
        if (!isPathInsideRoot(realTargetDir, dirPath, pathModule)) {
          throw protocolError(
            'PLUGIN_EXPORT_UNSAFE_PATH',
            `Unsafe export path outside target directory: ${relativePath}`,
          );
        }
        try {
          const lstat = await fsp.lstat(dirPath);
          if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
            throw protocolError(
              'PLUGIN_EXPORT_UNSAFE_PATH',
              `Refusing to traverse symbolic link or non-directory: ${relativePath}`,
            );
          }
          return;
        } catch (error) {
          if (!error || error.code !== 'ENOENT') throw error;
        }

        try {
          await fsp.mkdir(dirPath);
        } catch (mkdirError) {
          if (!mkdirError || mkdirError.code !== 'EEXIST') throw mkdirError;
          const lstat = await fsp.lstat(dirPath);
          if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
            throw protocolError(
              'PLUGIN_EXPORT_UNSAFE_PATH',
              `Refusing to traverse symbolic link or non-directory: ${relativePath}`,
            );
          }
        }
      })();
      ensuredDirPromises.set(dirPath, pending);
    }
    return pending;
  }

  // Second pass: create directories and atomically replace files via same-dir temp files.
  let totalBytes = 0;
  await runWithConcurrency(writePlan, effectiveConcurrency, async (entry, index) => {
    if (index > 0 && index % EVENT_LOOP_YIELD_BATCH === 0) {
      await yieldToEventLoop();
    }

    let cursorDir = realTargetDir;
    for (const seg of entry.parentSegments) {
      const nextDir = pathModule.join(cursorDir, seg);
      await ensureDirectorySegmentOnce(nextDir, entry.relativePath);
      cursorDir = nextDir;
    }

    const resolvedParent = await fsp.realpath(cursorDir);
    if (!isPathInsideRoot(realTargetDir, resolvedParent, pathModule)) {
      throw protocolError(
        'PLUGIN_EXPORT_UNSAFE_PATH',
        `Resolved parent directory escapes target root: ${entry.relativePath}`,
      );
    }

    // Re-check right before writing to narrow the symlink-swap window.
    await assertSafeFinalPath(fsp, entry.finalPath, entry.relativePath);

    const tempPath = pathModule.join(cursorDir, `.gsm-export-${randomUUID()}.tmp`);
    try {
      await fsp.writeFile(tempPath, entry.content, {
        encoding: 'utf8',
        flag: 'wx',
        ...(entry.existingMode !== null ? { mode: entry.existingMode } : {}),
      });
      const verifiedParent = await fsp.realpath(cursorDir);
      if (!isPathInsideRoot(realTargetDir, verifiedParent, pathModule)) {
        throw protocolError(
          'PLUGIN_EXPORT_UNSAFE_PATH',
          `Resolved parent directory escapes target root: ${entry.relativePath}`,
        );
      }
      await assertSafeFinalPath(fsp, entry.finalPath, entry.relativePath);
      await fsp.rename(tempPath, entry.finalPath);
    } catch (error) {
      try {
        await fsp.unlink(tempPath);
      } catch {
        /* best-effort temp cleanup */
      }
      throw error;
    }

    totalBytes += Buffer.byteLength(entry.content, 'utf8');
  });

  return {
    targetDir: realTargetDir,
    fileCount: writePlan.length,
    totalBytes,
  };
}

module.exports = {
  GSM_AUTO_END,
  GSM_AUTO_START,
  isManagedExportContent,
  validateExporterBundleFiles,
  writeExporterBundleToDirectory,
};

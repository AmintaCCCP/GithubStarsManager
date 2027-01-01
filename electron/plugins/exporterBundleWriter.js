'use strict';

const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {
  MAX_EXPORTER_BUNDLE_BYTES,
  protocolError,
  validateExporterFiles,
} = require('./pluginProtocol');

const GSM_AUTO_START = '<!-- GSM:AUTO-START -->';
const GSM_AUTO_END = '<!-- GSM:AUTO-END -->';
const ARCHIVED_DIR_NAME = '_archived';
const DEFAULT_EXPORTER_CONCURRENCY = 16;
const EVENT_LOOP_YIELD_BATCH = 500;

function yieldToEventLoop() {
  return new Promise((resolve) => setImmediate(resolve));
}

function sha256Hex(content) {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

/**
 * Returns true for OS or cloud-drive placeholder/temporary files that should be
 * safely ignored during incremental sync and unstarred archive scanning.
 */
function isIgnoredSyncPlaceholder(fileName) {
  if (typeof fileName !== 'string' || !fileName) return true;
  const lower = fileName.toLowerCase();
  if (
    lower === '.ds_store' ||
    lower === 'desktop.ini' ||
    lower === 'thumbs.db' ||
    lower.endsWith('.icloud') ||
    lower.endsWith('.tmp')
  ) {
    return true;
  }
  return false;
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

function isManagedRepositoryNoteContent(content) {
  const frontmatter = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!frontmatter) return false;
  const yaml = frontmatter[1];
  const isManaged = /^\s*gsm_managed:\s*['"]?true['"]?\s*$/m.test(yaml);
  const isIndex = /^\s*total_repositories:\s*\d+\s*$/m.test(yaml);
  return isManaged && !isIndex;
}

/**
 * Updates or inserts `status: unstarred` in a managed note's YAML frontmatter
 * while preserving the rest of the file (including manual notes after GSM:AUTO-END) verbatim.
 */
function markContentUnstarred(content) {
  const match = content.match(/^(---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))/);
  if (!match) return content;
  const [, open, yamlBody, close] = match;
  const rest = content.slice(match[0].length);
  if (/^\s*status:\s*['"]?unstarred['"]?\s*$/m.test(yamlBody)) {
    return content;
  }
  const nextYaml = /^\s*status:\s*.*$/m.test(yamlBody)
    ? yamlBody.replace(/^\s*status:\s*.*$/m, 'status: unstarred')
    : `${yamlBody}\nstatus: unstarred`;
  return `${open}${nextYaml}${close}${rest}`;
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
  return `${nextContent.slice(0, insertAt)}${suffix}`;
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

async function collectExistingMarkdownFiles(fsp, realTargetDir, pathModule) {
  const results = [];
  const queue = [{ dirPath: realTargetDir, relPrefix: '' }];

  while (queue.length > 0) {
    const { dirPath, relPrefix } = queue.shift();
    let entries;
    try {
      entries = await fsp.readdir(dirPath, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      const name = entry.name;
      if (isIgnoredSyncPlaceholder(name)) continue;
      if (name === ARCHIVED_DIR_NAME && relPrefix === '') continue;
      if (name.startsWith('.gsm-export-') && name.endsWith('.tmp')) continue;

      const fullPath = pathModule.join(dirPath, name);
      if (!isPathInsideRoot(realTargetDir, fullPath, pathModule)) continue;

      let lstat;
      try {
        lstat = await fsp.lstat(fullPath);
      } catch {
        continue;
      }
      if (lstat.isSymbolicLink()) continue;

      const relPath = relPrefix ? `${relPrefix}/${name}` : name;
      if (lstat.isDirectory()) {
        queue.push({ dirPath: fullPath, relPrefix: relPath });
      } else if (lstat.isFile() && name.toLowerCase().endsWith('.md')) {
        results.push({ fullPath, relativePath: relPath, stat: lstat });
      }
    }
  }

  return results;
}

/**
 * Safely write a validated multi-file exporter bundle into a user-selected directory.
 * Rejects path traversal and symlink escapes at every directory and file segment.
 * Performs SHA-256 content-hash comparison after `preserveManualSuffix` so unchanged
 * files perform zero disk writes and preserve their original `mtime`.
 * Optionally archives managed notes that are no longer in the current starred bundle.
 *
 * @param {{ targetDir: string, files: unknown, fsModule?: typeof fs, pathModule?: typeof path, concurrency?: number, allowUnmanagedOverwrite?: boolean, unstarredPolicy?: 'none' | 'mark-unstarred' | 'move-archived' }} options
 * @returns {Promise<{ targetDir: string, fileCount: number, createdCount: number, updatedCount: number, skippedCount: number, archivedCount: number, totalBytes: number }>}
 */
async function writeExporterBundleToDirectory({
  targetDir,
  files,
  fsModule = fs,
  pathModule = path,
  concurrency = DEFAULT_EXPORTER_CONCURRENCY,
  allowUnmanagedOverwrite = false,
  unstarredPolicy = 'none',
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

  // First pass: validate every destination path, parent segment, overwrite eligibility,
  // and compute SHA-256 content hashes after preserving manual suffixes.
  const writePlan = new Array(validatedFiles.length);
  const plannedRelativePaths = new Set();
  await runWithConcurrency(validatedFiles, effectiveConcurrency, async (file, index) => {
    if (index > 0 && index % EVENT_LOOP_YIELD_BATCH === 0) {
      await yieldToEventLoop();
    }

    plannedRelativePaths.add(file.relativePath);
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
    let existed = false;
    let skipped = false;
    const existingStat = await assertSafeFinalPath(fsp, finalPath, file.relativePath);
    if (existingStat) {
      existed = true;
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
      if (sha256Hex(existingContent) === sha256Hex(nextContent)) {
        skipped = true;
      }
    }

    writePlan[index] = {
      parentSegments,
      parentDir: cursorDir,
      finalPath,
      relativePath: file.relativePath,
      content: nextContent,
      existingMode,
      existed,
      skipped,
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

  async function atomicWriteFile(cursorDir, finalPath, relativePath, content, existingMode) {
    const resolvedParent = await fsp.realpath(cursorDir);
    if (!isPathInsideRoot(realTargetDir, resolvedParent, pathModule)) {
      throw protocolError(
        'PLUGIN_EXPORT_UNSAFE_PATH',
        `Resolved parent directory escapes target root: ${relativePath}`,
      );
    }

    await assertSafeFinalPath(fsp, finalPath, relativePath);

    const tempPath = pathModule.join(cursorDir, `.gsm-export-${randomUUID()}.tmp`);
    try {
      await fsp.writeFile(tempPath, content, {
        encoding: 'utf8',
        flag: 'wx',
        ...(existingMode !== null ? { mode: existingMode } : {}),
      });
      const verifiedParent = await fsp.realpath(cursorDir);
      if (!isPathInsideRoot(realTargetDir, verifiedParent, pathModule)) {
        throw protocolError(
          'PLUGIN_EXPORT_UNSAFE_PATH',
          `Resolved parent directory escapes target root: ${relativePath}`,
        );
      }
      await assertSafeFinalPath(fsp, finalPath, relativePath);
      await fsp.rename(tempPath, finalPath);
    } catch (error) {
      try {
        await fsp.unlink(tempPath);
      } catch {
        /* best-effort temp cleanup */
      }
      throw error;
    }
  }

  // Second pass: create directories and atomically write only changed or new files.
  let totalBytes = 0;
  let createdCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;
  await runWithConcurrency(writePlan, effectiveConcurrency, async (entry, index) => {
    if (index > 0 && index % EVENT_LOOP_YIELD_BATCH === 0) {
      await yieldToEventLoop();
    }

    if (entry.skipped) {
      skippedCount += 1;
      return;
    }

    let cursorDir = realTargetDir;
    for (const seg of entry.parentSegments) {
      const nextDir = pathModule.join(cursorDir, seg);
      await ensureDirectorySegmentOnce(nextDir, entry.relativePath);
      cursorDir = nextDir;
    }

    await atomicWriteFile(
      cursorDir,
      entry.finalPath,
      entry.relativePath,
      entry.content,
      entry.existingMode,
    );

    if (entry.existed) {
      updatedCount += 1;
    } else {
      createdCount += 1;
    }
    totalBytes += Buffer.byteLength(entry.content, 'utf8');
  });

  // Third pass (optional): safely archive managed repository notes that were unstarred.
  // Never deletes files or touches unmanaged user notes or cloud-sync placeholder files.
  let archivedCount = 0;
  if (unstarredPolicy === 'mark-unstarred' || unstarredPolicy === 'move-archived') {
    const existingMarkdownFiles = await collectExistingMarkdownFiles(
      fsp,
      realTargetDir,
      pathModule,
    );
    const candidates = existingMarkdownFiles.filter(
      (item) =>
        !plannedRelativePaths.has(item.relativePath) &&
        item.relativePath !== 'index.md' &&
        item.stat.size <= MAX_EXPORTER_BUNDLE_BYTES,
    );

    await runWithConcurrency(candidates, effectiveConcurrency, async (item) => {
      let existingContent;
      try {
        existingContent = await fsp.readFile(item.fullPath, 'utf8');
      } catch {
        return;
      }
      if (!isManagedRepositoryNoteContent(existingContent)) {
        return;
      }

      const markedContent = markContentUnstarred(existingContent);
      const existingMode = item.stat.mode & 0o777;

      if (unstarredPolicy === 'mark-unstarred') {
        if (sha256Hex(existingContent) === sha256Hex(markedContent)) {
          return;
        }
        const parentDir = pathModule.dirname(item.fullPath);
        await atomicWriteFile(
          parentDir,
          item.fullPath,
          item.relativePath,
          markedContent,
          existingMode,
        );
        archivedCount += 1;
        return;
      }

      // unstarredPolicy === 'move-archived'
      const archivedRelPath = `${ARCHIVED_DIR_NAME}/${item.relativePath}`;
      const archivedSegments = archivedRelPath.split('/');
      const archivedParentSegments = archivedSegments.slice(0, -1);
      const archivedFileName = archivedSegments[archivedSegments.length - 1];

      let cursorDir = realTargetDir;
      for (const seg of archivedParentSegments) {
        const nextDir = pathModule.join(cursorDir, seg);
        await ensureDirectorySegmentOnce(nextDir, archivedRelPath);
        cursorDir = nextDir;
      }

      const destPath = pathModule.join(cursorDir, archivedFileName);
      if (!isPathInsideRoot(realTargetDir, destPath, pathModule)) {
        return;
      }
      await atomicWriteFile(cursorDir, destPath, archivedRelPath, markedContent, existingMode);
      await fsp.unlink(item.fullPath);
      archivedCount += 1;
    });
  }

  return {
    targetDir: realTargetDir,
    fileCount: writePlan.length,
    createdCount,
    updatedCount,
    skippedCount,
    archivedCount,
    totalBytes,
  };
}

module.exports = {
  GSM_AUTO_END,
  GSM_AUTO_START,
  isIgnoredSyncPlaceholder,
  isManagedExportContent,
  markContentUnstarred,
  preserveManualSuffix,
  validateExporterBundleFiles,
  writeExporterBundleToDirectory,
};

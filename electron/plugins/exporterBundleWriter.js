'use strict';

const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {
  MAX_EXPORTER_BUNDLE_BYTES,
  normalizeExporterPathKey,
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

function parseFrontmatterScalar(yaml, key) {
  const match = yaml.match(new RegExp(`^[ \\t]*${key}:[ \\t]*(.*?)[ \\t]*$`, 'm'));
  if (!match) return null;
  const raw = match[1].trim();
  if (!raw) return null;
  if (raw.startsWith('"')) {
    try {
      const parsed = JSON.parse(raw);
      return typeof parsed === 'string' ? parsed : String(parsed);
    } catch {
      return null;
    }
  }
  if (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2) {
    return raw.slice(1, -1).replace(/''/g, "'");
  }
  return raw;
}

/**
 * Extract the stable repository identity from a managed repository note.
 * Returns `{ id, fullName }` for managed non-index notes, otherwise null.
 */
function parseManagedRepositoryNote(content) {
  if (!isManagedRepositoryNoteContent(content)) return null;
  const frontmatter = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  const yaml = frontmatter[1];
  const rawId = parseFrontmatterScalar(yaml, 'id');
  const rawFullName = parseFrontmatterScalar(yaml, 'full_name');
  const id = rawId && rawId.trim() ? rawId.trim() : null;
  const fullName = rawFullName && rawFullName.trim() ? rawFullName.trim().toLowerCase() : null;
  if (!id && !fullName) return null;
  return {
    id,
    fullName,
  };
}

function matchesPlannedActiveNote(note, planned) {
  if (note.id) {
    if (planned.ids.has(note.id)) return true;
    return Boolean(note.fullName && planned.idlessFullNames.has(note.fullName));
  }
  return Boolean(note.fullName && planned.fullNames.has(note.fullName));
}

async function selectFreeArchiveDestination({
  fsp,
  pathModule,
  cursorDir,
  parentRelativePath,
  fileName,
  reservedKeys,
}) {
  const dotIndex = fileName.lastIndexOf('.');
  const extension = dotIndex > 0 ? fileName.slice(dotIndex) : '';
  const baseName = extension ? fileName.slice(0, dotIndex) : fileName;
  for (let attempt = 1; attempt <= 10000; attempt += 1) {
    const candidateName = attempt === 1 ? fileName : `${baseName} (${attempt})${extension}`;
    const candidatePath = pathModule.join(cursorDir, candidateName);
    const relativePath = parentRelativePath
      ? `${parentRelativePath}/${candidateName}`
      : candidateName;
    const normalizedKey = normalizeExporterPathKey(relativePath);
    if (reservedKeys.has(normalizedKey)) continue;
    let exists = false;
    try {
      await fsp.lstat(candidatePath);
      exists = true;
    } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error;
    }
    if (!exists && !reservedKeys.has(normalizedKey)) {
      reservedKeys.add(normalizedKey);
      return { destPath: candidatePath, relativePath };
    }
  }
  throw protocolError(
    'PLUGIN_EXPORT_WRITE_FAILED',
    `Unable to find an available archive filename for ${fileName}`,
  );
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
      if (normalizeExporterPathKey(name) === ARCHIVED_DIR_NAME && relPrefix === '') continue;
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
 * Extract the manual suffix appended after `<!-- GSM:AUTO-END -->` (empty string if none).
 */
function extractManualSuffix(content) {
  const endIndex = content.indexOf(GSM_AUTO_END);
  if (endIndex === -1) return '';
  return content.slice(endIndex + GSM_AUTO_END.length);
}

/**
 * Pick the best source note among multiple legacy copies for the same repository:
 * prefers the copy with the longest non-empty trimmed manual suffix, breaking ties
 * by latest `mtimeMs`.
 */
function selectBestMigrationSource(candidates) {
  let best = candidates[0];
  let bestTrimmedLen = extractManualSuffix(best.content).trim().length;
  for (let i = 1; i < candidates.length; i += 1) {
    const candidate = candidates[i];
    const trimmedLen = extractManualSuffix(candidate.content).trim().length;
    if (trimmedLen > bestTrimmedLen) {
      best = candidate;
      bestTrimmedLen = trimmedLen;
    } else if (
      trimmedLen === bestTrimmedLen &&
      (candidate.stat?.mtimeMs ?? 0) > (best.stat?.mtimeMs ?? 0)
    ) {
      best = candidate;
    }
  }
  return best;
}

/**
 * Remove empty directories walking upwards from `startDir`, strictly stopping
 * before `realTargetDir` (never removes the Vault root or any non-empty directory).
 */
async function cleanupEmptyParentDirectories(fsp, startDir, realTargetDir, pathModule) {
  let cursor = startDir;
  while (
    cursor &&
    cursor !== realTargetDir &&
    isPathInsideRoot(realTargetDir, cursor, pathModule)
  ) {
    let entries;
    try {
      entries = await fsp.readdir(cursor);
    } catch {
      break;
    }
    const meaningfulEntries = entries.filter((name) => !isIgnoredSyncPlaceholder(name));
    if (meaningfulEntries.length > 0) {
      break;
    }
    // Only remove directory if truly empty on disk (don't delete unknown placeholder files)
    if (entries.length > 0) {
      break;
    }
    try {
      await fsp.rmdir(cursor);
    } catch {
      break;
    }
    const parent = pathModule.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
}

/**
 * Safely write a validated multi-file exporter bundle into a user-selected directory.
 * Rejects path traversal and symlink escapes at every directory and file segment.
 * Performs SHA-256 content-hash comparison after `preserveManualSuffix` so unchanged
 * files perform zero disk writes and preserve their original `mtime`.
 * Automatically migrates existing managed repository notes whose relative path changed
 * (e.g. category reassignment or toggling group-by-category), preserving manual suffixes
 * after `<!-- GSM:AUTO-END -->` and removing old copies only after atomic write succeeds.
 * Optionally archives managed notes that are no longer in the current starred bundle.
 *
 * @param {{ targetDir: string, files: unknown, fsModule?: typeof fs, pathModule?: typeof path, concurrency?: number, allowUnmanagedOverwrite?: boolean, unstarredPolicy?: 'none' | 'mark-unstarred' | 'move-archived' }} options
 * @returns {Promise<{ targetDir: string, fileCount: number, createdCount: number, updatedCount: number, skippedCount: number, archivedCount: number, movedCount: number, totalBytes: number }>}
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

  const plannedPathKeys = new Set(
    validatedFiles.map((file) => normalizeExporterPathKey(file.relativePath)),
  );

  // Pre-scan existing managed repository notes (excluding _archived/ and index.md)
  // so moved/recategorized repositories can migrate manual suffixes and clean up old copies.
  const existingManagedById = new Map();
  const existingManagedByFullName = new Map();
  const hasAnyPlannedRepoNote = validatedFiles.some((file) =>
    Boolean(parseManagedRepositoryNote(file.content)),
  );
  if (hasAnyPlannedRepoNote) {
    const preScanMarkdownFiles = await collectExistingMarkdownFiles(fsp, realTargetDir, pathModule);
    const nonPlannedMarkdownFiles = preScanMarkdownFiles.filter((item) => {
      const normalizedKey = normalizeExporterPathKey(item.relativePath);
      return (
        !plannedPathKeys.has(normalizedKey) &&
        normalizedKey !== 'index.md' &&
        item.stat.size <= MAX_EXPORTER_BUNDLE_BYTES
      );
    });
    await runWithConcurrency(nonPlannedMarkdownFiles, effectiveConcurrency, async (item) => {
      let existingContent;
      try {
        existingContent = await fsp.readFile(item.fullPath, 'utf8');
      } catch {
        return;
      }
      const parsedNote = parseManagedRepositoryNote(existingContent);
      if (!parsedNote) return;
      const record = {
        fullPath: item.fullPath,
        relativePath: item.relativePath,
        normalizedKey: normalizeExporterPathKey(item.relativePath),
        stat: item.stat,
        content: existingContent,
        note: parsedNote,
      };
      if (parsedNote.id) {
        const list = existingManagedById.get(parsedNote.id) ?? [];
        list.push(record);
        existingManagedById.set(parsedNote.id, list);
      }
      if (parsedNote.fullName) {
        const list = existingManagedByFullName.get(parsedNote.fullName) ?? [];
        list.push(record);
        existingManagedByFullName.set(parsedNote.fullName, list);
      }
    });
  }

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
    let existed = false;
    let skipped = false;
    let migratedSources = [];
    const plannedNote = parseManagedRepositoryNote(file.content);

    const findLegacySources = () => {
      if (!plannedNote) return [];
      const seenKeys = new Set();
      const matches = [];
      if (plannedNote.id && existingManagedById.has(plannedNote.id)) {
        for (const rec of existingManagedById.get(plannedNote.id)) {
          if (!seenKeys.has(rec.normalizedKey)) {
            seenKeys.add(rec.normalizedKey);
            matches.push(rec);
          }
        }
      }
      if (plannedNote.fullName && existingManagedByFullName.has(plannedNote.fullName)) {
        for (const rec of existingManagedByFullName.get(plannedNote.fullName)) {
          // Only match by fullName when either planned note or legacy note lacks an id,
          // or their ids match (prevents cross-repo collisions if a repo name was reused).
          if (plannedNote.id && rec.note.id && plannedNote.id !== rec.note.id) continue;
          if (!seenKeys.has(rec.normalizedKey)) {
            seenKeys.add(rec.normalizedKey);
            matches.push(rec);
          }
        }
      }
      return matches;
    };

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
        const legacySources = findLegacySources();
        if (legacySources.length > 0) {
          const allCandidates = [
            { content: existingContent, stat: existingStat },
            ...legacySources,
          ];
          const bestSource = selectBestMigrationSource(allCandidates);
          nextContent = preserveManualSuffix(bestSource.content, file.content);
          migratedSources = legacySources;
        } else {
          nextContent = preserveManualSuffix(existingContent, file.content);
        }
      }
      existingMode = existingStat.mode & 0o777;
      if (sha256Hex(existingContent) === sha256Hex(nextContent)) {
        skipped = true;
      }
    } else if (plannedNote) {
      const legacySources = findLegacySources();
      if (legacySources.length > 0) {
        const bestSource = selectBestMigrationSource(legacySources);
        nextContent = preserveManualSuffix(bestSource.content, file.content);
        existingMode = bestSource.stat.mode & 0o777;
        migratedSources = legacySources;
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
      migratedSources,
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
  // After each new path is atomically persisted, safely remove any migrated legacy
  // copies and clean up now-empty parent category directories.
  let totalBytes = 0;
  let createdCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;
  let movedCount = 0;
  const removedLegacyPaths = new Set();
  await runWithConcurrency(writePlan, effectiveConcurrency, async (entry, index) => {
    if (index > 0 && index % EVENT_LOOP_YIELD_BATCH === 0) {
      await yieldToEventLoop();
    }

    if (entry.skipped) {
      skippedCount += 1;
    } else {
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
      } else if (entry.migratedSources.length === 0) {
        createdCount += 1;
      }
      totalBytes += Buffer.byteLength(entry.content, 'utf8');
    }

    if (entry.migratedSources.length > 0) {
      let removedAnyForEntry = false;
      for (const legacy of entry.migratedSources) {
        if (removedLegacyPaths.has(legacy.fullPath)) continue;
        if (!isPathInsideRoot(realTargetDir, legacy.fullPath, pathModule)) continue;
        try {
          const lstat = await fsp.lstat(legacy.fullPath);
          if (lstat.isSymbolicLink() || !lstat.isFile()) continue;
          const currentLegacyContent = await fsp.readFile(legacy.fullPath, 'utf8');
          if (!isManagedRepositoryNoteContent(currentLegacyContent)) continue;
          await fsp.unlink(legacy.fullPath);
          removedLegacyPaths.add(legacy.fullPath);
          removedAnyForEntry = true;
          await cleanupEmptyParentDirectories(
            fsp,
            pathModule.dirname(legacy.fullPath),
            realTargetDir,
            pathModule,
          );
        } catch (unlinkError) {
          if (unlinkError && unlinkError.code === 'ENOENT') continue;
          // Non-fatal: new note is already safely persisted on disk.
        }
      }
      if (removedAnyForEntry) {
        movedCount += 1;
      }
    }
  });

  // Third pass (optional): safely archive managed repository notes that were unstarred.
  // Never deletes files or touches unmanaged user notes or cloud-sync placeholder files.
  let archivedCount = 0;
  if (unstarredPolicy === 'mark-unstarred' || unstarredPolicy === 'move-archived') {
    const plannedNotes = {
      ids: new Set(),
      fullNames: new Set(),
      idlessFullNames: new Set(),
    };
    for (const entry of writePlan) {
      const note = parseManagedRepositoryNote(entry.content);
      if (!note) continue;
      if (note.id) plannedNotes.ids.add(note.id);
      if (note.fullName) {
        plannedNotes.fullNames.add(note.fullName);
        if (!note.id) plannedNotes.idlessFullNames.add(note.fullName);
      }
    }

    const existingMarkdownFiles = await collectExistingMarkdownFiles(
      fsp,
      realTargetDir,
      pathModule,
    );
    const candidates = existingMarkdownFiles.filter((item) => {
      const normalizedKey = normalizeExporterPathKey(item.relativePath);
      return (
        !plannedPathKeys.has(normalizedKey) &&
        normalizedKey !== 'index.md' &&
        item.stat.size <= MAX_EXPORTER_BUNDLE_BYTES
      );
    });
    const reservedArchiveKeys = new Set();

    await runWithConcurrency(candidates, effectiveConcurrency, async (item) => {
      let existingContent;
      try {
        existingContent = await fsp.readFile(item.fullPath, 'utf8');
      } catch {
        return;
      }
      const existingNote = parseManagedRepositoryNote(existingContent);
      if (!existingNote) return;
      if (matchesPlannedActiveNote(existingNote, plannedNotes)) return;

      const existingMode = item.stat.mode & 0o777;

      if (unstarredPolicy === 'mark-unstarred') {
        let latestContent;
        try {
          latestContent = await fsp.readFile(item.fullPath, 'utf8');
        } catch {
          return;
        }
        const latestNote = parseManagedRepositoryNote(latestContent);
        if (!latestNote || matchesPlannedActiveNote(latestNote, plannedNotes)) return;
        const markedContent = markContentUnstarred(latestContent);
        if (sha256Hex(latestContent) === sha256Hex(markedContent)) {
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

      if (!isPathInsideRoot(realTargetDir, cursorDir, pathModule)) {
        return;
      }
      const { destPath, relativePath: destRelativePath } = await selectFreeArchiveDestination({
        fsp,
        pathModule,
        cursorDir,
        parentRelativePath: archivedParentSegments.join('/'),
        fileName: archivedFileName,
        reservedKeys: reservedArchiveKeys,
      });
      if (!isPathInsideRoot(realTargetDir, destPath, pathModule)) {
        return;
      }

      // Move first so edits written by Obsidian right up to this moment travel with the file.
      try {
        await fsp.rename(item.fullPath, destPath);
      } catch (error) {
        if (error && error.code === 'ENOENT') return;
        throw error;
      }

      try {
        const movedContent = await fsp.readFile(destPath, 'utf8');
        const markedContent = markContentUnstarred(movedContent);
        if (sha256Hex(movedContent) !== sha256Hex(markedContent)) {
          await atomicWriteFile(cursorDir, destPath, destRelativePath, markedContent, existingMode);
        }
        archivedCount += 1;
      } catch (error) {
        try {
          await fsp.lstat(item.fullPath);
        } catch {
          try {
            await fsp.rename(destPath, item.fullPath);
          } catch {
            /* best-effort restore; surface the original archive error */
          }
        }
        throw error;
      }
    });
  }

  return {
    targetDir: realTargetDir,
    fileCount: writePlan.length,
    createdCount,
    updatedCount,
    skippedCount,
    archivedCount,
    movedCount,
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

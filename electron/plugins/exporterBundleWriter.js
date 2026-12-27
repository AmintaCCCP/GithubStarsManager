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

function assertSafeFinalPath(fsModule, finalPath, relativePath) {
  if (!fsModule.existsSync(finalPath)) return null;
  const lstat = fsModule.lstatSync(finalPath);
  if (lstat.isSymbolicLink() || !lstat.isFile()) {
    throw protocolError(
      'PLUGIN_EXPORT_UNSAFE_PATH',
      `Refusing to overwrite symbolic link or non-regular file: ${relativePath}`,
    );
  }
  return lstat;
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
 *
 * @param {{ targetDir: string, files: unknown, fsModule?: typeof fs, pathModule?: typeof path }} options
 * @returns {{ targetDir: string, fileCount: number, totalBytes: number }}
 */
function writeExporterBundleToDirectory({ targetDir, files, fsModule = fs, pathModule = path }) {
  if (typeof targetDir !== 'string' || !targetDir.trim()) {
    throw protocolError('PLUGIN_EXPORT_INVALID_DIR', 'Target directory must be a non-empty string');
  }

  const validatedFiles = validateExporterBundleFiles(files);

  let realTargetDir;
  try {
    realTargetDir = fsModule.realpathSync(targetDir);
  } catch {
    throw protocolError('PLUGIN_EXPORT_INVALID_DIR', 'Target directory does not exist');
  }

  const rootStat = fsModule.statSync(realTargetDir);
  if (!rootStat.isDirectory()) {
    throw protocolError('PLUGIN_EXPORT_INVALID_DIR', 'Target path is not a directory');
  }

  // First pass: validate every destination path, parent segment, and overwrite
  // eligibility before writing any file so conflicts never leave partial output.
  const writePlan = [];
  for (const file of validatedFiles) {
    const segments = file.relativePath.split('/');
    const parentSegments = segments.slice(0, -1);
    const fileName = segments[segments.length - 1];

    let cursorDir = realTargetDir;
    for (const seg of parentSegments) {
      const nextDir = pathModule.join(cursorDir, seg);
      if (!isPathInsideRoot(realTargetDir, nextDir, pathModule)) {
        throw protocolError(
          'PLUGIN_EXPORT_UNSAFE_PATH',
          `Unsafe export path outside target directory: ${file.relativePath}`,
        );
      }
      if (fsModule.existsSync(nextDir)) {
        const lstat = fsModule.lstatSync(nextDir);
        if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
          throw protocolError(
            'PLUGIN_EXPORT_UNSAFE_PATH',
            `Refusing to traverse symbolic link or non-directory: ${file.relativePath}`,
          );
        }
      }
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
    const existingStat = assertSafeFinalPath(fsModule, finalPath, file.relativePath);
    if (existingStat) {
      if (existingStat.size > MAX_EXPORTER_BUNDLE_BYTES) {
        throw protocolError(
          'PLUGIN_EXPORT_OVERWRITE_BLOCKED',
          `Refusing to overwrite existing unmanaged file: ${file.relativePath}`,
        );
      }
      const existingContent = fsModule.readFileSync(finalPath, 'utf8');
      if (!isManagedExportContent(existingContent)) {
        throw protocolError(
          'PLUGIN_EXPORT_OVERWRITE_BLOCKED',
          `Refusing to overwrite existing unmanaged file: ${file.relativePath}`,
        );
      }
      nextContent = preserveManualSuffix(existingContent, file.content);
      existingMode = existingStat.mode & 0o777;
    }

    writePlan.push({
      parentSegments,
      finalPath,
      relativePath: file.relativePath,
      content: nextContent,
      existingMode,
    });
  }

  // Second pass: create directories and atomically replace files via same-dir temp files.
  let totalBytes = 0;
  for (const entry of writePlan) {
    let cursorDir = realTargetDir;
    for (const seg of entry.parentSegments) {
      const nextDir = pathModule.join(cursorDir, seg);
      if (!fsModule.existsSync(nextDir)) {
        fsModule.mkdirSync(nextDir);
      } else {
        const lstat = fsModule.lstatSync(nextDir);
        if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
          throw protocolError(
            'PLUGIN_EXPORT_UNSAFE_PATH',
            `Refusing to traverse symbolic link or non-directory: ${entry.relativePath}`,
          );
        }
      }
      cursorDir = nextDir;
    }

    const resolvedParent = fsModule.realpathSync(cursorDir);
    if (!isPathInsideRoot(realTargetDir, resolvedParent, pathModule)) {
      throw protocolError(
        'PLUGIN_EXPORT_UNSAFE_PATH',
        `Resolved parent directory escapes target root: ${entry.relativePath}`,
      );
    }

    // Re-check right before writing to narrow the symlink-swap window.
    assertSafeFinalPath(fsModule, entry.finalPath, entry.relativePath);

    const tempPath = pathModule.join(cursorDir, `.gsm-export-${randomUUID()}.tmp`);
    try {
      fsModule.writeFileSync(tempPath, entry.content, {
        encoding: 'utf8',
        flag: 'wx',
        ...(entry.existingMode !== null ? { mode: entry.existingMode } : {}),
      });
      const verifiedParent = fsModule.realpathSync(cursorDir);
      if (!isPathInsideRoot(realTargetDir, verifiedParent, pathModule)) {
        throw protocolError(
          'PLUGIN_EXPORT_UNSAFE_PATH',
          `Resolved parent directory escapes target root: ${entry.relativePath}`,
        );
      }
      assertSafeFinalPath(fsModule, entry.finalPath, entry.relativePath);
      fsModule.renameSync(tempPath, entry.finalPath);
    } catch (error) {
      try {
        if (fsModule.existsSync(tempPath)) fsModule.unlinkSync(tempPath);
      } catch {
        /* best-effort temp cleanup */
      }
      throw error;
    }

    totalBytes += Buffer.byteLength(entry.content, 'utf8');
  }

  return {
    targetDir: realTargetDir,
    fileCount: writePlan.length,
    totalBytes,
  };
}

module.exports = {
  validateExporterBundleFiles,
  writeExporterBundleToDirectory,
};

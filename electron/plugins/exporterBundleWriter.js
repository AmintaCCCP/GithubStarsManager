'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  MAX_EXPORTER_FILES,
  MAX_EXPORTER_BUNDLE_BYTES,
  protocolError,
  validateExporterRelativePath,
} = require('./pluginProtocol');

function isPathInsideRoot(rootDir, candidatePath, pathModule = path) {
  const relative = pathModule.relative(rootDir, candidatePath);
  if (!relative) return true;
  return !relative.startsWith('..') && !pathModule.isAbsolute(relative);
}

/**
 * Validate an exporter multi-file payload before touching disk.
 * @param {unknown} files
 * @returns {Array<{ relativePath: string, content: string }>}
 */
function validateExporterBundleFiles(files) {
  if (!Array.isArray(files) || files.length === 0) {
    throw protocolError('PLUGIN_EXPORT_BUNDLE_EMPTY', 'Exporter bundle files must not be empty');
  }
  if (files.length > MAX_EXPORTER_FILES) {
    throw protocolError(
      'PLUGIN_RESULT_TOO_LARGE',
      `Exporter files exceed the maximum count (${MAX_EXPORTER_FILES})`,
    );
  }

  const seen = new Set();
  let totalBytes = 0;
  return files.map((item) => {
    if (!item || typeof item !== 'object' || typeof item.content !== 'string') {
      throw protocolError(
        'PLUGIN_RESULT_INVALID',
        'Each exporter file must include relativePath and string content',
      );
    }
    const relativePath = validateExporterRelativePath(item.relativePath);
    if (seen.has(relativePath)) {
      throw protocolError(
        'PLUGIN_RESULT_INVALID',
        `Duplicate exporter relativePath '${relativePath}'`,
      );
    }
    seen.add(relativePath);
    totalBytes += Buffer.byteLength(item.content, 'utf8');
    if (totalBytes > MAX_EXPORTER_BUNDLE_BYTES) {
      throw protocolError(
        'PLUGIN_RESULT_TOO_LARGE',
        'Exporter multi-file bundle exceeds the size limit',
      );
    }
    return { relativePath, content: item.content };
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

  // First pass: validate every destination path & parent segment before writing any file.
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
    if (fsModule.existsSync(finalPath)) {
      const lstat = fsModule.lstatSync(finalPath);
      if (lstat.isSymbolicLink() || lstat.isDirectory()) {
        throw protocolError(
          'PLUGIN_EXPORT_UNSAFE_PATH',
          `Refusing to overwrite symbolic link or directory: ${file.relativePath}`,
        );
      }
    }

    writePlan.push({
      parentSegments,
      finalPath,
      relativePath: file.relativePath,
      content: file.content,
    });
  }

  // Second pass: create directories and write files.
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

    fsModule.writeFileSync(entry.finalPath, entry.content, 'utf8');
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

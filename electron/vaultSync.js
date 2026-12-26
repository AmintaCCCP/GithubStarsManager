'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const AUTO_START_MARKER = '<!-- GSM:AUTO-START -->';
const AUTO_END_MARKER = '<!-- GSM:AUTO-END -->';
const MAX_VAULT_FILES = 5000;
const MAX_VAULT_TOTAL_BYTES = 50 * 1024 * 1024;

function sha256(content) {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

function validateSafeRelativePath(relativePath) {
  if (typeof relativePath !== 'string' || relativePath.trim() === '') {
    throw new Error('Relative path must be a non-empty string');
  }
  const normalized = relativePath.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    throw new Error(`Absolute path is not allowed: ${relativePath}`);
  }
  // eslint-disable-next-line no-control-regex -- intentionally block ASCII control chars in file paths
  if (/[\x00-\x1f<>:"|?*]/.test(normalized)) {
    throw new Error(`Illegal characters in path: ${relativePath}`);
  }
  const segments = normalized.split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') {
      throw new Error(`Invalid path segment in: ${relativePath}`);
    }
  }
  return segments.join('/');
}

/**
 * 保留用户在 <!-- GSM:AUTO-START --> 与 <!-- GSM:AUTO-END --> 之外编写的笔记与 [[wikilink]]。
 * 如果目标文件已存在且包含完整边界标记，仅替换标记区间内的内容；
 * 若目标文件存在但缺少标记（用户自行创建的文件），保留原内容并将自动区块置于顶部。
 */
function mergeAutoBlock(existingContent, incomingContent) {
  const incomingStart = incomingContent.indexOf(AUTO_START_MARKER);
  const incomingEnd = incomingContent.indexOf(AUTO_END_MARKER);
  const autoBlock =
    incomingStart !== -1 && incomingEnd !== -1 && incomingEnd > incomingStart
      ? incomingContent.slice(incomingStart, incomingEnd + AUTO_END_MARKER.length)
      : `${AUTO_START_MARKER}\n${incomingContent.trimEnd()}\n${AUTO_END_MARKER}`;

  const existingStart = existingContent.indexOf(AUTO_START_MARKER);
  const existingEnd = existingContent.indexOf(AUTO_END_MARKER);
  if (existingStart !== -1 && existingEnd !== -1 && existingEnd > existingStart) {
    const before = existingContent.slice(0, existingStart);
    const after = existingContent.slice(existingEnd + AUTO_END_MARKER.length);
    return `${before}${autoBlock}${after}`;
  }

  const trimmedExisting = existingContent.trimStart();
  if (!trimmedExisting) return incomingContent;
  return `${autoBlock}\n\n${trimmedExisting}`;
}

function writeFileAtomic(targetPath, content) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = `${targetPath}.gsm-tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  try {
    fs.writeFileSync(tempPath, content, 'utf8');
    fs.renameSync(tempPath, targetPath);
  } catch (error) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      /* best-effort cleanup */
    }
    throw error;
  }
}

function checkDirectory(targetDir) {
  if (typeof targetDir !== 'string' || targetDir.trim() === '') {
    return { ok: false, error: 'Target directory is required' };
  }
  const resolved = path.resolve(targetDir);
  try {
    if (!fs.existsSync(resolved)) {
      return { ok: false, error: 'Directory does not exist', path: resolved };
    }
    const stat = fs.statSync(resolved);
    if (!stat.isDirectory()) {
      return { ok: false, error: 'Target path is not a directory', path: resolved };
    }
    fs.accessSync(resolved, fs.constants.W_OK | fs.constants.R_OK);
    return { ok: true, path: resolved };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Directory is not writable',
      path: resolved,
    };
  }
}

async function selectDirectory(showOpenDialog, ownerWindow, defaultPath) {
  if (typeof showOpenDialog !== 'function') {
    return { success: false, error: 'Directory picker is unavailable' };
  }
  const result = await showOpenDialog(ownerWindow, {
    defaultPath: typeof defaultPath === 'string' && defaultPath ? defaultPath : undefined,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || !Array.isArray(result.filePaths) || !result.filePaths[0]) {
    return { success: false, canceled: true };
  }
  const selected = result.filePaths[0];
  const check = checkDirectory(selected);
  if (!check.ok) {
    return { success: false, error: check.error };
  }
  return { success: true, path: check.path };
}

/**
 * 执行本地 Obsidian Vault 增量同步。
 * - 严禁删除目录内非应用创建的无关文件。
 * - 通过 SHA-256 比对跳过无变更文件，保持文件 mtime 不变。
 * - 使用临时文件 + 原子重命名写入，避免中断损坏已有笔记。
 */
function syncVault({ targetDir, files, preserveManualNotes = true, dryRun = false }) {
  const dirCheck = checkDirectory(targetDir);
  if (!dirCheck.ok) {
    return { success: false, error: dirCheck.error };
  }
  if (!Array.isArray(files) || files.length === 0) {
    return { success: false, error: 'No files provided for vault sync' };
  }
  if (files.length > MAX_VAULT_FILES) {
    return { success: false, error: `Too many files (max ${MAX_VAULT_FILES})` };
  }

  const rootDir = dirCheck.path;
  let totalBytes = 0;
  const prepared = [];

  for (const item of files) {
    if (!item || typeof item !== 'object' || typeof item.content !== 'string') {
      return {
        success: false,
        error: 'Each vault file must provide relativePath and string content',
      };
    }
    let safeRel;
    try {
      safeRel = validateSafeRelativePath(item.relativePath);
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Invalid path' };
    }
    totalBytes += Buffer.byteLength(item.content, 'utf8');
    if (totalBytes > MAX_VAULT_TOTAL_BYTES) {
      return { success: false, error: 'Vault sync payload exceeds the maximum size limit' };
    }
    const resolvedTarget = path.resolve(rootDir, safeRel);
    const relativeCheck = path.relative(rootDir, resolvedTarget);
    if (relativeCheck.startsWith('..') || path.isAbsolute(relativeCheck)) {
      return { success: false, error: `Path escapes target directory: ${safeRel}` };
    }
    prepared.push({
      relativePath: safeRel,
      targetPath: resolvedTarget,
      content: item.content,
      isMarkdown: safeRel.toLowerCase().endsWith('.md'),
      preserveBlock: item.preserveManualNotes !== false && preserveManualNotes,
    });
  }

  let added = 0;
  let updated = 0;
  let skipped = 0;
  const details = [];

  for (const entry of prepared) {
    const exists = fs.existsSync(entry.targetPath);
    if (!exists) {
      if (!dryRun) {
        writeFileAtomic(entry.targetPath, entry.content);
      }
      added += 1;
      details.push({ relativePath: entry.relativePath, action: 'added' });
      continue;
    }

    const existingContent = fs.readFileSync(entry.targetPath, 'utf8');
    const nextContent =
      entry.isMarkdown && entry.preserveBlock
        ? mergeAutoBlock(existingContent, entry.content)
        : entry.content;

    if (sha256(existingContent) === sha256(nextContent)) {
      skipped += 1;
      details.push({ relativePath: entry.relativePath, action: 'skipped' });
      continue;
    }

    if (!dryRun) {
      writeFileAtomic(entry.targetPath, nextContent);
    }
    updated += 1;
    details.push({ relativePath: entry.relativePath, action: 'updated' });
  }

  return {
    success: true,
    summary: {
      targetDir: rootDir,
      added,
      updated,
      skipped,
      total: prepared.length,
      dryRun: Boolean(dryRun),
      syncedAt: new Date().toISOString(),
      files: details.slice(0, 200),
    },
  };
}

module.exports = {
  AUTO_START_MARKER,
  AUTO_END_MARKER,
  MAX_VAULT_FILES,
  MAX_VAULT_TOTAL_BYTES,
  validateSafeRelativePath,
  mergeAutoBlock,
  checkDirectory,
  selectDirectory,
  syncVault,
};

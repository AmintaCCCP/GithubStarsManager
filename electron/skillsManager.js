'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');
const {
  GSM_AUTO_END,
  GSM_AUTO_START,
  isManagedExportContent,
  writeExporterBundleToDirectory,
} = require('./plugins/exporterBundleWriter');

const MAX_SKILL_FILE_BYTES = 128 * 1024;
const MAX_SCAN_DEPTH = 4;
const MAX_LOCAL_SKILLS = 300;
const SKILL_BASENAMES = new Set(['SKILL.md', 'AGENTS.md', '.cursorrules', 'CLAUDE.md', 'mcp.json']);
const SNAPSHOT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function sha256Text(content) {
  return crypto
    .createHash('sha256')
    .update(String(content || ''), 'utf8')
    .digest('hex');
}

function getDefaultSkillTargets(options = {}) {
  const home = typeof options.homedir === 'function' ? options.homedir() : os.homedir();
  return [
    {
      id: 'claude',
      label: 'Claude Code (~/.claude/skills)',
      dirPath: path.join(home, '.claude', 'skills'),
    },
    {
      id: 'codex',
      label: 'Codex (~/.codex/skills)',
      dirPath: path.join(home, '.codex', 'skills'),
    },
    {
      id: 'cursor',
      label: 'Cursor (~/.cursor/rules)',
      dirPath: path.join(home, '.cursor', 'rules'),
    },
    {
      id: 'agents',
      label: 'Agents (~/.agents/skills)',
      dirPath: path.join(home, '.agents', 'skills'),
    },
  ];
}

function getStandardScanRoots(options = {}) {
  const home = typeof options.homedir === 'function' ? options.homedir() : os.homedir();
  return [
    { scope: 'claude', rootDir: path.join(home, '.claude', 'skills') },
    { scope: 'codex', rootDir: path.join(home, '.codex', 'skills') },
    { scope: 'cursor', rootDir: path.join(home, '.cursor') },
    { scope: 'agents', rootDir: path.join(home, '.agents', 'skills') },
  ];
}

function isSkillAssetFile(fileName, relativePosixPath) {
  if (SKILL_BASENAMES.has(fileName)) return true;
  if (/\.mdc?$/i.test(fileName) && /(?:^|\/)(?:skills|rules)\//i.test(relativePosixPath)) {
    return true;
  }
  return false;
}

function parseQuickMeta(content, filePath) {
  const rawContent = String(content || '');
  const fm = rawContent.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  let name = '';
  let description = '';
  let sourceRepo = '';
  if (fm) {
    const body = fm[1];
    const readField = (key) => {
      const m = body.match(new RegExp(`^\\s*${key}:\\s*["']?([^"'\\r\\n]+)["']?\\s*$`, 'm'));
      return m ? m[1].trim() : '';
    };
    name = readField('name');
    description = readField('description');
    sourceRepo = readField('source_repo') || readField('repo') || '';
  }
  const readMarker = (markerName) => {
    const match = rawContent.match(
      new RegExp(`^[ \\t]*<!-- GSM:${markerName}(?:[ \\t]+([^\\r\\n]*?))?[ \\t]*-->[ \\t]*$`, 'm'),
    );
    return match && match[1] ? match[1].trim() : '';
  };
  sourceRepo = readMarker('SOURCE-REPO') || sourceRepo;
  const sourcePath = readMarker('SOURCE-PATH');
  const remoteSha = readMarker('REMOTE-SHA');
  const baseHash = readMarker('BASE-HASH');
  if (!name) {
    const heading = rawContent.match(/^#\s+(.+)$/m);
    if (heading) {
      name = heading[1].trim();
    } else {
      const base = path.basename(filePath);
      name = base.toUpperCase() === 'SKILL.MD' ? path.basename(path.dirname(filePath)) : base;
    }
  }
  return { name, description, sourceRepo, sourcePath, remoteSha, baseHash };
}

function stripManagedSkillContent(content) {
  const lines = String(content || '').split(/(?<=\n)/);
  const kept = [];
  for (const line of lines) {
    const withoutEnding = line.replace(/\r?\n$/, '');
    const trimmed = withoutEnding.trim();
    if (trimmed === GSM_AUTO_START || trimmed === GSM_AUTO_END || trimmed.startsWith('<!-- GSM:')) {
      continue;
    }
    kept.push(line);
  }
  return kept.join('').trimEnd();
}

/**
 * Automatically scan standard local Agent Skills directories (without requiring
 * any manual clone root configuration) plus optional whitelisted workspace roots.
 */
async function scanStandardSkillDirectories(options = {}) {
  const standardRoots = getStandardScanRoots(options);
  const workspaceRoots = Array.isArray(options.workspaceRoots) ? options.workspaceRoots : [];
  const results = [];
  const seenPaths = new Set();

  async function walkDir(dirPath, rootDir, scope, depth, hiddenWhitelistOnly) {
    if (results.length >= MAX_LOCAL_SKILLS || depth > MAX_SCAN_DEPTH) return;
    let entries;
    try {
      entries = await fsp.readdir(dirPath, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (results.length >= MAX_LOCAL_SKILLS) break;
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isSymbolicLink()) continue;

      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist') {
          continue;
        }
        if (hiddenWhitelistOnly) {
          if (
            entry.name === '.claude' ||
            entry.name === '.cursor' ||
            entry.name === '.agents' ||
            entry.name === 'skills' ||
            entry.name === 'rules'
          ) {
            await walkDir(fullPath, rootDir, scope, depth + 1, false);
          }
        } else {
          await walkDir(fullPath, rootDir, scope, depth + 1, false);
        }
        continue;
      }

      if (!entry.isFile()) continue;
      const relPosix = path.relative(rootDir, fullPath).split(path.sep).join('/');
      if (!isSkillAssetFile(entry.name, `${scope}/${relPosix}`)) continue;

      let stat;
      try {
        stat = await fsp.stat(fullPath);
      } catch {
        continue;
      }
      if (stat.size > MAX_SKILL_FILE_BYTES) continue;

      let content;
      try {
        content = await fsp.readFile(fullPath, 'utf8');
      } catch {
        continue;
      }

      const canonical = path.resolve(fullPath);
      if (seenPaths.has(canonical)) continue;
      seenPaths.add(canonical);

      const meta = parseQuickMeta(content, fullPath);
      const managed = isManagedExportContent(content);
      results.push({
        id: `local:${sha256Text(canonical).slice(0, 16)}`,
        scope,
        rootDir,
        filePath: canonical,
        relativePath: relPosix,
        fileName: entry.name,
        name: meta.name,
        description: meta.description,
        sourceRepo: meta.sourceRepo || undefined,
        sourcePath: meta.sourcePath || undefined,
        remoteSha: meta.remoteSha || undefined,
        baseContentHash: meta.baseHash || undefined,
        managed,
        content,
        contentHash: sha256Text(managed ? stripManagedSkillContent(content) : content),
        sizeBytes: stat.size,
        updatedAt: stat.mtime.toISOString(),
      });
    }
  }

  for (const item of standardRoots) {
    if (!fs.existsSync(item.rootDir)) continue;
    await walkDir(item.rootDir, item.rootDir, item.scope, 0, false);
  }

  for (const wsRoot of workspaceRoots) {
    if (typeof wsRoot !== 'string' || !wsRoot.trim() || !fs.existsSync(wsRoot)) continue;
    await walkDir(wsRoot, wsRoot, 'workspace', 0, true);
  }

  results.sort((a, b) => a.name.localeCompare(b.name));
  return results;
}

function wrapManagedSkillContent(content, relativePath, sourceRepo, sourcePath, remoteSha) {
  const rawInput = String(content ?? '');
  const ext = path.extname(relativePath).toLowerCase();
  if (ext === '.json') {
    // Keep JSON valid without HTML comments
    return rawInput;
  }
  if (isManagedExportContent(rawInput)) {
    return rawInput;
  }
  const rawContent = rawInput.trimEnd();
  const markerValue = (value) =>
    String(value ?? '')
      .replace(/[\r\n]+/g, ' ')
      .trim();
  const markers = [];
  if (markerValue(sourceRepo)) markers.push(`<!-- GSM:SOURCE-REPO ${markerValue(sourceRepo)} -->`);
  if (markerValue(sourcePath)) markers.push(`<!-- GSM:SOURCE-PATH ${markerValue(sourcePath)} -->`);
  if (markerValue(remoteSha)) markers.push(`<!-- GSM:REMOTE-SHA ${markerValue(remoteSha)} -->`);
  markers.push(`<!-- GSM:BASE-HASH ${sha256Text(rawContent)} -->`);
  return `${GSM_AUTO_START}\n${markers.join('\n')}\n${rawContent}\n${GSM_AUTO_END}\n`;
}

async function listSkillBackups({ backupRoot }) {
  if (!backupRoot || !fs.existsSync(backupRoot)) return [];
  let entries;
  try {
    entries = await fsp.readdir(backupRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  const snapshots = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const metaPath = path.join(backupRoot, entry.name, 'snapshot.json');
    try {
      const meta = JSON.parse(await fsp.readFile(metaPath, 'utf8'));
      snapshots.push({ id: entry.name, ...meta });
    } catch {
      // Skip invalid snapshot
    }
  }
  snapshots.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  return snapshots.slice(0, 30);
}

/**
 * Safely install or update a Skill file into a target directory.
 * Reuses exporterBundleWriter path/symlink/managed guards, blocks silent overwrite
 * of unmanaged files unless `forceOverwrite: true`, and stores a rollback snapshot.
 */
async function installOrUpdateSkill({
  targetDir,
  relativePath,
  content,
  sourceRepo,
  sourcePath,
  remoteSha,
  forceOverwrite = false,
  backupRoot,
}) {
  if (typeof targetDir !== 'string' || !targetDir.trim()) {
    return { ok: false, errorCode: 'INVALID_TARGET_DIR', error: 'Target directory is required' };
  }
  if (typeof relativePath !== 'string' || !relativePath.trim()) {
    return { ok: false, errorCode: 'INVALID_RELATIVE_PATH', error: 'Relative path is required' };
  }

  const normalizedRel = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (normalizedRel.includes('..') || path.isAbsolute(normalizedRel)) {
    return { ok: false, errorCode: 'UNSAFE_PATH', error: 'Path traversal is not allowed' };
  }

  await fsp.mkdir(targetDir, { recursive: true });
  const realTargetDir = await fsp.realpath(targetDir);
  const destinationPath = path.resolve(realTargetDir, normalizedRel);
  const relCheck = path.relative(realTargetDir, destinationPath);
  if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
    return { ok: false, errorCode: 'UNSAFE_PATH', error: 'Destination escapes target directory' };
  }

  let existingContent = null;
  try {
    const lstat = await fsp.lstat(destinationPath);
    if (lstat.isSymbolicLink() || !lstat.isFile()) {
      return {
        ok: false,
        errorCode: 'UNSAFE_PATH',
        error: 'Refusing to overwrite symlink or non-regular file',
      };
    }
    existingContent = await fsp.readFile(destinationPath, 'utf8');
  } catch (err) {
    if (!err || err.code !== 'ENOENT') {
      return { ok: false, errorCode: 'READ_FAILED', error: err.message || String(err) };
    }
  }

  // Block silent overwrite of unmanaged user files unless explicitly confirmed
  if (existingContent !== null && !isManagedExportContent(existingContent) && !forceOverwrite) {
    return {
      ok: false,
      requiresConfirmation: true,
      errorCode: 'UNMANAGED_FILE_EXISTS',
      targetPath: destinationPath,
      error: 'An unmanaged local file already exists at the destination',
    };
  }

  // Save rollback snapshot if overwriting an existing file
  let snapshotId = null;
  if (existingContent !== null && backupRoot) {
    snapshotId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomUUID().slice(0, 8)}`;
    const snapshotDir = path.join(backupRoot, snapshotId);
    await fsp.mkdir(snapshotDir, { recursive: true });
    await fsp.writeFile(path.join(snapshotDir, 'content.bak'), existingContent, 'utf8');
    await fsp.writeFile(
      path.join(snapshotDir, 'snapshot.json'),
      `${JSON.stringify(
        {
          targetPath: destinationPath,
          relativePath: normalizedRel,
          sourceRepo: sourceRepo || '',
          createdAt: new Date().toISOString(),
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
  }

  const finalContent = wrapManagedSkillContent(
    String(content ?? ''),
    normalizedRel,
    sourceRepo,
    sourcePath,
    remoteSha,
  );

  try {
    await writeExporterBundleToDirectory({
      targetDir: realTargetDir,
      files: [{ relativePath: normalizedRel, content: finalContent }],
      allowUnmanagedOverwrite: Boolean(forceOverwrite),
    });
  } catch (err) {
    return {
      ok: false,
      errorCode: err.code || 'WRITE_FAILED',
      error: err instanceof Error ? err.message : String(err),
    };
  }

  return {
    ok: true,
    targetPath: destinationPath,
    snapshotId,
    contentHash: sha256Text(finalContent),
  };
}

function isPathStrictlyInside(rootDir, candidatePath) {
  const relative = path.relative(rootDir, candidatePath);
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function realPathIfExists(candidatePath) {
  try {
    return fs.realpathSync(candidatePath);
  } catch {
    return candidatePath;
  }
}

async function rollbackSkill({ snapshotId, backupRoot, homedir }) {
  if (
    typeof snapshotId !== 'string' ||
    !SNAPSHOT_ID_RE.test(snapshotId) ||
    snapshotId.includes('..') ||
    !backupRoot
  ) {
    return { ok: false, errorCode: 'INVALID_SNAPSHOT', error: 'Snapshot ID is required' };
  }
  const resolvedBackupRoot = path.resolve(backupRoot);
  const snapshotDir = path.resolve(resolvedBackupRoot, snapshotId);
  if (
    path.dirname(snapshotDir) !== resolvedBackupRoot ||
    !isPathStrictlyInside(resolvedBackupRoot, snapshotDir)
  ) {
    return { ok: false, errorCode: 'INVALID_SNAPSHOT', error: 'Snapshot ID escapes backup root' };
  }
  const metaPath = path.join(snapshotDir, 'snapshot.json');
  const contentPath = path.join(snapshotDir, 'content.bak');
  try {
    const meta = JSON.parse(await fsp.readFile(metaPath, 'utf8'));
    if (typeof meta.targetPath !== 'string' || !meta.targetPath.trim()) {
      return { ok: false, errorCode: 'UNSAFE_PATH', error: 'Snapshot target path is invalid' };
    }
    const targetPath = path.resolve(meta.targetPath);
    const canonicalTargetPath = realPathIfExists(targetPath);
    const allowedRoots = getDefaultSkillTargets({ homedir }).map((target) =>
      path.resolve(target.dirPath),
    );
    const isAllowedTarget = allowedRoots.some((rootDir) => {
      if (isPathStrictlyInside(rootDir, targetPath)) return true;
      const canonicalRootDir = realPathIfExists(rootDir);
      return (
        canonicalRootDir !== rootDir && isPathStrictlyInside(canonicalRootDir, canonicalTargetPath)
      );
    });
    if (!isAllowedTarget) {
      return {
        ok: false,
        errorCode: 'UNSAFE_PATH',
        error: 'Snapshot target path is outside allowed skill directories',
      };
    }
    const previousContent = await fsp.readFile(contentPath, 'utf8');
    const lstat = await fsp.lstat(targetPath).catch(() => null);
    if (lstat && (lstat.isSymbolicLink() || !lstat.isFile())) {
      return { ok: false, errorCode: 'UNSAFE_PATH', error: 'Refusing to rollback onto symlink' };
    }
    await fsp.mkdir(path.dirname(targetPath), { recursive: true });
    const tempPath = `${targetPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    await fsp.writeFile(tempPath, previousContent, 'utf8');
    await fsp.rename(tempPath, targetPath);
    return {
      ok: true,
      targetPath,
      snapshotId,
    };
  } catch (err) {
    return {
      ok: false,
      errorCode: 'ROLLBACK_FAILED',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

module.exports = {
  getDefaultSkillTargets,
  installOrUpdateSkill,
  listSkillBackups,
  parseQuickMeta,
  rollbackSkill,
  scanStandardSkillDirectories,
  sha256Text,
  wrapManagedSkillContent,
};

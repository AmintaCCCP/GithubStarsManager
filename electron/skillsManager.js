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
const MAX_TREE_PREVIEW_BYTES = 256 * 1024;
const MAX_TREE_DEPTH = 6;
const MAX_TREE_ENTRIES = 250;
const MAX_SCAN_DEPTH = 4;
const MAX_LOCAL_SKILLS = 300;
const SKILL_BASENAMES = new Set(['SKILL.md', 'AGENTS.md', '.cursorrules', 'CLAUDE.md', 'mcp.json']);
const SNAPSHOT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const IGNORED_TREE_DIRS = new Set(['node_modules', '.git', 'dist']);
const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.bmp',
  '.tiff',
  '.pdf',
  '.zip',
  '.tar',
  '.gz',
  '.tgz',
  '.bz2',
  '.xz',
  '.7z',
  '.rar',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.wasm',
  '.bin',
  '.o',
  '.a',
  '.mp3',
  '.mp4',
  '.mov',
  '.avi',
  '.mkv',
  '.wav',
  '.flac',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
  '.db',
  '.sqlite',
  '.sqlite3',
  '.icns',
]);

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
        enabled: true,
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

  // Scan quarantined disabled skills stored outside all standardRoots
  if (typeof options.disabledRoot === 'string' && options.disabledRoot.trim()) {
    const disabledRoot = path.resolve(options.disabledRoot);
    if (fs.existsSync(disabledRoot)) {
      const disabledEntries = await scanDisabledSkillDirectory(disabledRoot, seenPaths);
      for (const item of disabledEntries) {
        if (results.length >= MAX_LOCAL_SKILLS) break;
        results.push(item);
      }
    }
  }

  results.sort((a, b) => a.name.localeCompare(b.name));
  return results;
}

async function scanDisabledSkillDirectory(disabledRoot, seenPaths) {
  const items = [];
  let entries;
  try {
    entries = await fsp.readdir(disabledRoot, { withFileTypes: true });
  } catch {
    return items;
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const containerDir = path.join(disabledRoot, entry.name);
    const manifestPath = path.join(containerDir, 'manifest.json');
    let manifest;
    try {
      manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
    } catch {
      continue;
    }
    if (!manifest || typeof manifest.originalDir !== 'string') continue;

    const payloadDir = path.join(containerDir, 'skill');
    if (!fs.existsSync(payloadDir)) continue;

    const entryKind = manifest.entryKind === 'file' ? 'file' : 'dir';
    let entryFilePath = null;
    if (entryKind === 'file' && typeof manifest.entryFileName === 'string') {
      const candidate = path.join(payloadDir, path.basename(manifest.entryFileName));
      if (fs.existsSync(candidate)) {
        entryFilePath = candidate;
      }
    } else {
      entryFilePath = await findPrimarySkillEntryFile(payloadDir);
    }
    if (!entryFilePath) continue;

    let stat;
    let content;
    try {
      const lstat = await fsp.lstat(entryFilePath);
      if (lstat.isSymbolicLink() || !lstat.isFile() || lstat.size > MAX_SKILL_FILE_BYTES) continue;
      stat = lstat;
      content = await fsp.readFile(entryFilePath, 'utf8');
    } catch {
      continue;
    }

    const canonical = path.resolve(entryFilePath);
    if (seenPaths.has(canonical)) continue;
    seenPaths.add(canonical);

    const meta = parseQuickMeta(content, entryFilePath);
    const managed = isManagedExportContent(content);
    const rootDir =
      typeof manifest.rootDir === 'string' && manifest.rootDir.trim()
        ? manifest.rootDir
        : path.dirname(manifest.originalDir);
    const scope =
      typeof manifest.scope === 'string' && manifest.scope.trim() ? manifest.scope : 'claude';
    const relPosix =
      typeof manifest.relativePath === 'string' && manifest.relativePath.trim()
        ? manifest.relativePath
        : path
            .relative(rootDir, path.join(manifest.originalDir, path.basename(entryFilePath)))
            .split(path.sep)
            .join('/');

    const originalEntryPath = path.resolve(manifest.originalDir, path.basename(entryFilePath));

    items.push({
      id: `local:${sha256Text(originalEntryPath).slice(0, 16)}`,
      scope,
      rootDir,
      filePath: canonical,
      relativePath: relPosix,
      fileName: path.basename(entryFilePath),
      name: meta.name || manifest.name || path.basename(manifest.originalDir),
      description: meta.description,
      sourceRepo: meta.sourceRepo || undefined,
      sourcePath: meta.sourcePath || undefined,
      remoteSha: meta.remoteSha || undefined,
      baseContentHash: meta.baseHash || undefined,
      managed,
      enabled: false,
      disabledId: entry.name,
      disabledAt: manifest.disabledAt || undefined,
      originalDir: manifest.originalDir,
      content,
      contentHash: sha256Text(managed ? stripManagedSkillContent(content) : content),
      sizeBytes: stat.size,
      updatedAt: stat.mtime.toISOString(),
    });
  }
  return items;
}

async function findPrimarySkillEntryFile(skillDir) {
  let entries;
  try {
    entries = await fsp.readdir(skillDir, { withFileTypes: true });
  } catch {
    return null;
  }
  const preferredOrder = ['SKILL.md', 'AGENTS.md', 'CLAUDE.md', '.cursorrules', 'mcp.json'];
  for (const name of preferredOrder) {
    const match = entries.find((e) => e.isFile() && !e.isSymbolicLink() && e.name === name);
    if (match) return path.join(skillDir, match.name);
  }
  const mdFile = entries.find((e) => e.isFile() && !e.isSymbolicLink() && /\.mdc?$/i.test(e.name));
  if (mdFile) return path.join(skillDir, mdFile.name);
  return null;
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

function normalizeForPlatformCompare(filePath) {
  const resolved = path.resolve(filePath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isPathStrictlyInside(rootDir, candidatePath) {
  const normRoot = normalizeForPlatformCompare(rootDir);
  const normCandidate = normalizeForPlatformCompare(candidatePath);
  const relative = path.relative(normRoot, normCandidate);
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function isPathSameOrInside(rootDir, candidatePath) {
  const normRoot = normalizeForPlatformCompare(rootDir);
  const normCandidate = normalizeForPlatformCompare(candidatePath);
  if (normRoot === normCandidate) return true;
  const relative = path.relative(normRoot, normCandidate);
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function resolveCanonicalWithExistingAncestor(candidatePath) {
  const resolved = path.resolve(candidatePath);
  const pendingSegments = [];
  let current = resolved;
  while (true) {
    try {
      const real = fs.realpathSync(current);
      return pendingSegments.length > 0 ? path.join(real, ...pendingSegments) : real;
    } catch (err) {
      if (!err || (err.code !== 'ENOENT' && err.code !== 'ENOTDIR')) {
        return null;
      }
      const parent = path.dirname(current);
      if (parent === current) {
        return null;
      }
      pendingSegments.unshift(path.basename(current));
      current = parent;
    }
  }
}

function hasSymlinkWithinRelativePath(baseDir, targetPath) {
  const rel = path.relative(baseDir, targetPath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return true;
  if (!rel) return false;
  const segments = rel.split(path.sep).filter(Boolean);
  let cursor = baseDir;
  for (const seg of segments) {
    cursor = path.join(cursor, seg);
    try {
      const stat = fs.lstatSync(cursor);
      if (stat.isSymbolicLink()) return true;
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        break;
      }
      return true;
    }
  }
  return false;
}

function getAllAllowedSkillRoots({ homedir } = {}) {
  const standard = getStandardScanRoots({ homedir }).map((r) => path.resolve(r.rootDir));
  const defaults = getDefaultSkillTargets({ homedir }).map((t) => path.resolve(t.dirPath));
  return Array.from(new Set([...standard, ...defaults]));
}

function isInsideAllowedRoots(candidatePath, allowedRoots) {
  if (typeof candidatePath !== 'string' || !candidatePath.trim()) return false;
  const resolvedCandidate = path.resolve(candidatePath);
  const canonicalCandidate = resolveCanonicalWithExistingAncestor(resolvedCandidate);
  if (!canonicalCandidate) return false;
  return allowedRoots.some((rootDir) => {
    const resolvedRoot = path.resolve(rootDir);
    if (!isPathStrictlyInside(resolvedRoot, resolvedCandidate)) return false;
    const canonicalRoot = resolveCanonicalWithExistingAncestor(resolvedRoot);
    if (!canonicalRoot) return false;
    if (!isPathStrictlyInside(canonicalRoot, canonicalCandidate)) return false;
    if (hasSymlinkWithinRelativePath(resolvedRoot, resolvedCandidate)) return false;
    return true;
  });
}

function isPathSameOrInsideAllowedRoots(candidatePath, allowedRoots) {
  if (typeof candidatePath !== 'string' || !candidatePath.trim()) return false;
  const resolvedCandidate = path.resolve(candidatePath);
  const canonicalCandidate = resolveCanonicalWithExistingAncestor(resolvedCandidate);
  if (!canonicalCandidate) return false;
  return allowedRoots.some((rootDir) => {
    const resolvedRoot = path.resolve(rootDir);
    if (!isPathSameOrInside(resolvedRoot, resolvedCandidate)) return false;
    const canonicalRoot = resolveCanonicalWithExistingAncestor(resolvedRoot);
    if (!canonicalRoot) return false;
    if (!isPathSameOrInside(canonicalRoot, canonicalCandidate)) return false;
    if (hasSymlinkWithinRelativePath(resolvedRoot, resolvedCandidate)) return false;
    return true;
  });
}

function isCanonicalPathSameOrInsideRoots(realPath, allowedRoots) {
  return allowedRoots.some((rootDir) => {
    const canonicalRoot = resolveCanonicalWithExistingAncestor(rootDir);
    if (!canonicalRoot) return false;
    return isPathSameOrInside(canonicalRoot, realPath);
  });
}

async function pathExistsLstat(targetPath) {
  try {
    await fsp.lstat(targetPath);
    return true;
  } catch (err) {
    if (err && err.code === 'ENOENT') return false;
    return true;
  }
}

function isBinaryBuffer(buf) {
  const len = Math.min(buf.length, 512);
  for (let i = 0; i < len; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

/**
 * Recursively scan a Skill root directory for text/code files.
 * Skips node_modules, .git, dist, symlinks, and binary files.
 */
async function readSkillTree(skillDir, options = {}) {
  if (typeof skillDir !== 'string' || !skillDir.trim()) {
    return { ok: false, errorCode: 'INVALID_DIR', error: 'Skill directory is required', nodes: [] };
  }
  const maxBytes =
    typeof options.maxBytes === 'number' && options.maxBytes > 0
      ? options.maxBytes
      : MAX_TREE_PREVIEW_BYTES;
  const allowedRoots =
    Array.isArray(options.allowedRoots) && options.allowedRoots.length > 0
      ? options.allowedRoots
      : null;
  if (allowedRoots && !isPathSameOrInsideAllowedRoots(skillDir, allowedRoots)) {
    return {
      ok: false,
      errorCode: 'UNSAFE_PATH',
      error: 'Skill directory is outside allowed skill roots',
      nodes: [],
    };
  }
  let realRoot;
  try {
    const lstat = await fsp.lstat(skillDir);
    if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
      return {
        ok: false,
        errorCode: 'UNSAFE_PATH',
        error: 'Skill directory must be a real directory',
        nodes: [],
      };
    }
    realRoot = await fsp.realpath(skillDir);
  } catch (err) {
    return {
      ok: false,
      errorCode: 'NOT_FOUND',
      error: err instanceof Error ? err.message : String(err),
      nodes: [],
    };
  }
  if (allowedRoots && !isCanonicalPathSameOrInsideRoots(realRoot, allowedRoots)) {
    return {
      ok: false,
      errorCode: 'UNSAFE_PATH',
      error: 'Skill directory escapes allowed skill roots',
      nodes: [],
    };
  }

  let fileCount = 0;
  let truncated = false;

  async function walk(currentDir, depth) {
    if (depth > MAX_TREE_DEPTH || fileCount >= MAX_TREE_ENTRIES) {
      if (fileCount >= MAX_TREE_ENTRIES) truncated = true;
      return [];
    }
    let entries;
    try {
      entries = await fsp.readdir(currentDir, { withFileTypes: true });
    } catch {
      return [];
    }

    const dirs = [];
    const files = [];

    for (const entry of entries) {
      if (fileCount >= MAX_TREE_ENTRIES) {
        truncated = true;
        break;
      }
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (IGNORED_TREE_DIRS.has(entry.name)) continue;
        const fullDir = path.join(currentDir, entry.name);
        const relPosix = path.relative(realRoot, fullDir).split(path.sep).join('/');
        const children = await walk(fullDir, depth + 1);
        if (children.length > 0) {
          dirs.push({
            name: entry.name,
            relativePath: relPosix,
            type: 'dir',
            children,
          });
        }
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (BINARY_EXTENSIONS.has(ext)) continue;

      const fullFile = path.join(currentDir, entry.name);
      let stat;
      try {
        stat = await fsp.lstat(fullFile);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink() || !stat.isFile()) continue;

      const relPosix = path.relative(realRoot, fullFile).split(path.sep).join('/');
      fileCount += 1;
      files.push({
        name: entry.name,
        relativePath: relPosix,
        type: 'file',
        ext: ext || undefined,
        sizeBytes: stat.size,
        tooLarge: stat.size > maxBytes || undefined,
      });
    }

    dirs.sort((a, b) => a.name.localeCompare(b.name));
    files.sort((a, b) => {
      if (depth === 0) {
        const aIsEntry = a.name.toUpperCase() === 'SKILL.MD';
        const bIsEntry = b.name.toUpperCase() === 'SKILL.MD';
        if (aIsEntry !== bIsEntry) return aIsEntry ? -1 : 1;
      }
      return a.name.localeCompare(b.name);
    });

    return [...dirs, ...files];
  }

  const nodes = await walk(realRoot, 0);
  return {
    ok: true,
    rootDir: realRoot,
    nodes,
    fileCount,
    truncated,
  };
}

/**
 * Safely read a single text/code file inside a Skill root directory.
 * Rejects path traversal, cross-platform escapes, symlinks along any segment,
 * binary payloads, and files exceeding maxBytes (default 256KB).
 */
async function readSkillFile(skillDir, relativePath, options = {}) {
  if (typeof skillDir !== 'string' || !skillDir.trim()) {
    return { ok: false, errorCode: 'INVALID_DIR', error: 'Skill directory is required' };
  }
  if (typeof relativePath !== 'string' || !relativePath.trim()) {
    return { ok: false, errorCode: 'INVALID_PATH', error: 'Relative path is required' };
  }
  if (relativePath.includes('\0')) {
    return { ok: false, errorCode: 'UNSAFE_PATH', error: 'Null byte in path is not allowed' };
  }

  const normalizedRel = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalizedRel || path.isAbsolute(relativePath) || /^[A-Za-z]:/.test(relativePath)) {
    return { ok: false, errorCode: 'UNSAFE_PATH', error: 'Absolute path is not allowed' };
  }
  const segments = normalizedRel.split('/').filter(Boolean);
  if (segments.length === 0 || segments.some((seg) => seg === '..' || seg === '.')) {
    return { ok: false, errorCode: 'UNSAFE_PATH', error: 'Path traversal is not allowed' };
  }

  const allowedRoots =
    Array.isArray(options.allowedRoots) && options.allowedRoots.length > 0
      ? options.allowedRoots
      : null;
  if (allowedRoots && !isPathSameOrInsideAllowedRoots(skillDir, allowedRoots)) {
    return {
      ok: false,
      errorCode: 'UNSAFE_PATH',
      error: 'Skill directory is outside allowed skill roots',
    };
  }

  let realRoot;
  try {
    const rootLstat = await fsp.lstat(skillDir);
    if (rootLstat.isSymbolicLink() || !rootLstat.isDirectory()) {
      return { ok: false, errorCode: 'UNSAFE_PATH', error: 'Skill root is not a real directory' };
    }
    realRoot = await fsp.realpath(skillDir);
  } catch (err) {
    return {
      ok: false,
      errorCode: 'NOT_FOUND',
      error: err instanceof Error ? err.message : String(err),
    };
  }
  if (allowedRoots && !isCanonicalPathSameOrInsideRoots(realRoot, allowedRoots)) {
    return {
      ok: false,
      errorCode: 'UNSAFE_PATH',
      error: 'Skill directory escapes allowed skill roots',
    };
  }

  // Walk each segment and reject any symlink along the path
  let cursor = realRoot;
  for (const seg of segments) {
    cursor = path.join(cursor, seg);
    let segStat;
    try {
      segStat = await fsp.lstat(cursor);
    } catch (err) {
      return {
        ok: false,
        errorCode: 'NOT_FOUND',
        error: err instanceof Error ? err.message : String(err),
      };
    }
    if (segStat.isSymbolicLink()) {
      return { ok: false, errorCode: 'SYMLINK_REJECTED', error: 'Symbolic links are not allowed' };
    }
  }

  let realTarget;
  try {
    realTarget = await fsp.realpath(cursor);
  } catch (err) {
    return {
      ok: false,
      errorCode: 'NOT_FOUND',
      error: err instanceof Error ? err.message : String(err),
    };
  }
  if (!isPathStrictlyInside(realRoot, realTarget)) {
    return { ok: false, errorCode: 'UNSAFE_PATH', error: 'File escapes skill directory' };
  }

  const stat = await fsp.lstat(realTarget);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    return { ok: false, errorCode: 'UNSAFE_PATH', error: 'Target is not a regular file' };
  }

  const ext = path.extname(realTarget).toLowerCase();
  if (BINARY_EXTENSIONS.has(ext)) {
    return { ok: false, errorCode: 'BINARY_FILE', error: 'Binary files cannot be previewed' };
  }

  const maxBytes =
    typeof options.maxBytes === 'number' && options.maxBytes > 0
      ? options.maxBytes
      : MAX_TREE_PREVIEW_BYTES;
  if (stat.size > maxBytes) {
    return {
      ok: false,
      errorCode: 'FILE_TOO_LARGE',
      error: `File exceeds preview limit (${maxBytes} bytes)`,
      sizeBytes: stat.size,
    };
  }

  const buffer = await fsp.readFile(realTarget);
  if (isBinaryBuffer(buffer)) {
    return { ok: false, errorCode: 'BINARY_FILE', error: 'Binary files cannot be previewed' };
  }

  return {
    ok: true,
    relativePath: segments.join('/'),
    content: buffer.toString('utf8'),
    sizeBytes: stat.size,
    ext: ext || undefined,
  };
}

async function copyDirSafe(srcDir, destDir) {
  await fsp.mkdir(destDir, { recursive: true });
  const entries = await fsp.readdir(srcDir, { withFileTypes: true });
  let copiedFiles = 0;
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copiedFiles += await copyDirSafe(srcPath, destPath);
    } else if (entry.isFile()) {
      await fsp.copyFile(srcPath, destPath);
      copiedFiles += 1;
    }
  }
  return copiedFiles;
}

async function countRegularFiles(dirPath) {
  const entries = await fsp.readdir(dirPath, { withFileTypes: true });
  let count = 0;
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      count += await countRegularFiles(full);
    } else if (entry.isFile()) {
      count += 1;
    }
  }
  return count;
}

async function movePathAtomic(srcPath, destPath, isDir) {
  await fsp.mkdir(path.dirname(destPath), { recursive: true });
  try {
    await fsp.rename(srcPath, destPath);
    return;
  } catch (err) {
    if (!err || err.code !== 'EXDEV') {
      throw err;
    }
  }
  // Cross-device fallback: copy -> verify -> remove
  if (isDir) {
    const expectedFiles = await countRegularFiles(srcPath);
    const copiedFiles = await copyDirSafe(srcPath, destPath);
    if (copiedFiles !== expectedFiles) {
      await fsp.rm(destPath, { recursive: true, force: true }).catch(() => {});
      throw new Error('Cross-device directory copy verification failed');
    }
    await fsp.rm(srcPath, { recursive: true, force: true });
  } else {
    const srcStat = await fsp.stat(srcPath);
    await fsp.copyFile(srcPath, destPath);
    const destStat = await fsp.stat(destPath);
    if (destStat.size !== srcStat.size) {
      await fsp.rm(destPath, { force: true }).catch(() => {});
      throw new Error('Cross-device file copy verification failed');
    }
    await fsp.rm(srcPath, { force: true });
  }
}

function normalizeSkillTargets(targets) {
  if (!targets) return [];
  return Array.isArray(targets) ? targets : [targets];
}

function inferScopeForPath(targetPath, homedir) {
  const standardRoots = getStandardScanRoots({ homedir });
  for (const item of standardRoots) {
    if (isPathStrictlyInside(item.rootDir, targetPath)) {
      return { scope: item.scope, rootDir: path.resolve(item.rootDir) };
    }
  }
  return null;
}

/**
 * Enable or disable one or more local Skills by moving them into/out of
 * an external quarantine directory (`userData/skills-disabled`).
 */
async function setSkillEnabled({ targets, enabled, disabledRoot, homedir }) {
  if (typeof disabledRoot !== 'string' || !disabledRoot.trim()) {
    return {
      ok: false,
      errorCode: 'INVALID_DISABLED_ROOT',
      error: 'Disabled quarantine root is required',
      results: [],
    };
  }
  const resolvedDisabledRoot = path.resolve(disabledRoot);
  const allowedRoots = getAllAllowedSkillRoots({ homedir });
  // Ensure disabledRoot itself is outside all standardRoots
  if (
    allowedRoots.some(
      (root) =>
        isPathSameOrInside(root, resolvedDisabledRoot) ||
        isPathSameOrInside(resolvedDisabledRoot, root),
    )
  ) {
    return {
      ok: false,
      errorCode: 'UNSAFE_DISABLED_ROOT',
      error: 'Disabled root must be outside all standard skill directories',
      results: [],
    };
  }

  const normalizedTargets = normalizeSkillTargets(targets);
  if (normalizedTargets.length === 0) {
    return { ok: true, results: [], succeeded: 0, failed: 0 };
  }

  const results = [];
  for (const rawTarget of normalizedTargets) {
    const target = typeof rawTarget === 'string' ? { dirPath: rawTarget } : rawTarget || {};
    if (enabled) {
      // Re-enable from quarantine
      try {
        let disabledId = typeof target.disabledId === 'string' ? target.disabledId.trim() : '';
        if (!disabledId && typeof target.dirPath === 'string' && target.dirPath.trim()) {
          const resolved = path.resolve(target.dirPath);
          if (isPathStrictlyInside(resolvedDisabledRoot, resolved)) {
            const rel = path.relative(resolvedDisabledRoot, resolved);
            disabledId = rel.split(path.sep)[0] || '';
          }
        }
        if (!disabledId || !SNAPSHOT_ID_RE.test(disabledId) || disabledId.includes('..')) {
          results.push({
            ok: false,
            errorCode: 'INVALID_DISABLED_ID',
            error: 'Invalid disabled skill identifier',
          });
          continue;
        }
        const containerDir = path.resolve(resolvedDisabledRoot, disabledId);
        if (
          path.dirname(containerDir) !== resolvedDisabledRoot ||
          !isPathStrictlyInside(resolvedDisabledRoot, containerDir)
        ) {
          results.push({
            ok: false,
            errorCode: 'UNSAFE_PATH',
            error: 'Disabled container escapes quarantine root',
          });
          continue;
        }
        const manifestPath = path.join(containerDir, 'manifest.json');
        const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
        const originalDir = path.resolve(String(manifest.originalDir || ''));
        const payloadDir = path.join(containerDir, 'skill');
        const entryKind = manifest.entryKind === 'file' ? 'file' : 'dir';
        if (
          entryKind === 'file' &&
          typeof manifest.entryFileName === 'string' &&
          manifest.entryFileName.trim()
        ) {
          const safeFileName = path.basename(manifest.entryFileName);
          const srcFile = path.join(payloadDir, safeFileName);
          const destFile = path.join(originalDir, safeFileName);
          if (!isInsideAllowedRoots(destFile, allowedRoots)) {
            results.push({
              ok: false,
              errorCode: 'UNSAFE_PATH',
              error: 'Original skill path is outside allowed skill directories',
            });
            continue;
          }
          if (await pathExistsLstat(destFile)) {
            results.push({
              ok: false,
              errorCode: 'TARGET_EXISTS',
              targetPath: destFile,
              error: 'Target skill file already exists',
            });
            continue;
          }
          await movePathAtomic(srcFile, destFile, false);
          await fsp.rm(containerDir, { recursive: true, force: true });
          results.push({ ok: true, enabled: true, dirPath: originalDir, targetPath: destFile });
        } else {
          if (!isInsideAllowedRoots(originalDir, allowedRoots)) {
            results.push({
              ok: false,
              errorCode: 'UNSAFE_PATH',
              error: 'Original skill path is outside allowed skill directories',
            });
            continue;
          }
          if (await pathExistsLstat(originalDir)) {
            results.push({
              ok: false,
              errorCode: 'TARGET_EXISTS',
              targetPath: originalDir,
              error: 'Target skill directory already exists',
            });
            continue;
          }
          await movePathAtomic(payloadDir, originalDir, true);
          await fsp.rm(containerDir, { recursive: true, force: true });
          results.push({ ok: true, enabled: true, dirPath: originalDir, targetPath: originalDir });
        }
      } catch (err) {
        results.push({
          ok: false,
          errorCode: 'ENABLE_FAILED',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    } else {
      // Disable into external quarantine
      try {
        const dirPath = typeof target.dirPath === 'string' ? path.resolve(target.dirPath) : '';
        const filePath = typeof target.filePath === 'string' ? path.resolve(target.filePath) : '';
        const isRootDir = allowedRoots.some(
          (r) => normalizeForPlatformCompare(r) === normalizeForPlatformCompare(dirPath),
        );

        let entryKind = 'dir';
        let sourceToMove = dirPath;
        let originalDir = dirPath;
        let entryFileName = target.fileName || (filePath ? path.basename(filePath) : undefined);

        if (isRootDir) {
          // Skill file lives directly in a standard root (e.g. ~/.cursor/rules/foo.mdc)
          if (!filePath || !isInsideAllowedRoots(filePath, allowedRoots)) {
            results.push({
              ok: false,
              errorCode: 'UNSAFE_PATH',
              error: 'Refusing to disable a standard skill root directory',
            });
            continue;
          }
          entryKind = 'file';
          sourceToMove = filePath;
          originalDir = path.dirname(filePath);
          entryFileName = path.basename(filePath);
        } else if (!dirPath || !isInsideAllowedRoots(dirPath, allowedRoots)) {
          results.push({
            ok: false,
            errorCode: 'UNSAFE_PATH',
            error: 'Skill directory is outside allowed skill directories',
          });
          continue;
        }

        const lstat = await fsp.lstat(sourceToMove);
        if (lstat.isSymbolicLink()) {
          results.push({
            ok: false,
            errorCode: 'SYMLINK_REJECTED',
            error: 'Refusing to disable a symbolic link',
          });
          continue;
        }

        const inferred = inferScopeForPath(sourceToMove, homedir);
        const scope = target.scope || inferred?.scope || 'claude';
        const rootDir = target.rootDir || inferred?.rootDir || path.dirname(originalDir);
        const slugBase = path
          .basename(entryKind === 'file' ? entryFileName || 'skill' : originalDir)
          .replace(/[^A-Za-z0-9._-]+/g, '-')
          .replace(/^-+|-+$/g, '');
        const disabledId = `${slugBase || 'skill'}-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;
        const containerDir = path.join(resolvedDisabledRoot, disabledId);
        const payloadDir = path.join(containerDir, 'skill');

        await fsp.mkdir(containerDir, { recursive: true });
        if (entryKind === 'file') {
          await fsp.mkdir(payloadDir, { recursive: true });
          await movePathAtomic(sourceToMove, path.join(payloadDir, entryFileName), false);
        } else {
          await movePathAtomic(sourceToMove, payloadDir, true);
        }

        const manifest = {
          id: disabledId,
          entryKind,
          entryFileName: entryFileName || undefined,
          originalDir,
          rootDir,
          scope,
          relativePath: target.relativePath || undefined,
          name: target.name || undefined,
          disabledAt: new Date().toISOString(),
        };
        const manifestPath = path.join(containerDir, 'manifest.json');
        const manifestTmpPath = `${manifestPath}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
        try {
          await fsp.writeFile(manifestTmpPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
          await fsp.rename(manifestTmpPath, manifestPath);
        } catch (writeErr) {
          await fsp.rm(manifestTmpPath, { force: true }).catch(() => {});
          if (entryKind === 'file') {
            await movePathAtomic(path.join(payloadDir, entryFileName), sourceToMove, false).catch(
              () => {},
            );
          } else {
            await movePathAtomic(payloadDir, sourceToMove, true).catch(() => {});
          }
          await fsp.rm(containerDir, { recursive: true, force: true }).catch(() => {});
          throw writeErr;
        }

        results.push({
          ok: true,
          enabled: false,
          disabledId,
          dirPath: payloadDir,
          originalDir,
        });
      } catch (err) {
        results.push({
          ok: false,
          errorCode: 'DISABLE_FAILED',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  const succeeded = results.filter((r) => r.ok).length;
  const failed = results.length - succeeded;
  return {
    ok: failed === 0,
    results,
    succeeded,
    failed,
  };
}

/**
 * Safely delete one or more local Skills after creating a full directory backup snapshot
 * in `backupRoot` (supports rollback via `rollbackSkill`).
 */
async function deleteSkill({ targets, backupRoot, disabledRoot, homedir }) {
  if (typeof backupRoot !== 'string' || !backupRoot.trim()) {
    return {
      ok: false,
      errorCode: 'INVALID_BACKUP_ROOT',
      error: 'Backup root is required before deleting a skill',
      results: [],
      snapshotIds: [],
    };
  }
  const resolvedBackupRoot = path.resolve(backupRoot);
  const resolvedDisabledRoot =
    typeof disabledRoot === 'string' && disabledRoot.trim() ? path.resolve(disabledRoot) : null;
  const allowedRoots = getAllAllowedSkillRoots({ homedir });
  const normalizedTargets = normalizeSkillTargets(targets);
  if (normalizedTargets.length === 0) {
    return { ok: true, results: [], snapshotIds: [] };
  }

  const results = [];
  const snapshotIds = [];

  for (const rawTarget of normalizedTargets) {
    const target = typeof rawTarget === 'string' ? { dirPath: rawTarget } : rawTarget || {};
    try {
      const dirPath = typeof target.dirPath === 'string' ? path.resolve(target.dirPath) : '';
      const filePath = typeof target.filePath === 'string' ? path.resolve(target.filePath) : '';

      // Determine whether target is in disabled quarantine or active standard root
      let inDisabledQuarantine = false;
      let quarantineContainer = null;
      let restoreTargetPath = dirPath;
      let sourceToBackup = dirPath;
      let entryKind = 'dir';

      if (
        resolvedDisabledRoot &&
        ((typeof target.disabledId === 'string' && target.disabledId.trim()) ||
          (dirPath && isPathStrictlyInside(resolvedDisabledRoot, dirPath)))
      ) {
        const disabledId =
          typeof target.disabledId === 'string' && target.disabledId.trim()
            ? target.disabledId.trim()
            : path.relative(resolvedDisabledRoot, dirPath).split(path.sep)[0];
        if (!disabledId || !SNAPSHOT_ID_RE.test(disabledId) || disabledId.includes('..')) {
          results.push({ ok: false, errorCode: 'UNSAFE_PATH', error: 'Invalid disabled skill ID' });
          continue;
        }
        quarantineContainer = path.resolve(resolvedDisabledRoot, disabledId);
        if (path.dirname(quarantineContainer) !== resolvedDisabledRoot) {
          results.push({ ok: false, errorCode: 'UNSAFE_PATH', error: 'Quarantine path escape' });
          continue;
        }
        const manifest = JSON.parse(
          await fsp.readFile(path.join(quarantineContainer, 'manifest.json'), 'utf8'),
        );
        inDisabledQuarantine = true;
        entryKind = manifest.entryKind === 'file' ? 'file' : 'dir';
        sourceToBackup =
          entryKind === 'file' && manifest.entryFileName
            ? path.join(quarantineContainer, 'skill', path.basename(manifest.entryFileName))
            : path.join(quarantineContainer, 'skill');
        restoreTargetPath =
          entryKind === 'file' && manifest.entryFileName
            ? path.join(path.resolve(manifest.originalDir), path.basename(manifest.entryFileName))
            : path.resolve(manifest.originalDir);
        if (!isInsideAllowedRoots(restoreTargetPath, allowedRoots)) {
          results.push({
            ok: false,
            errorCode: 'UNSAFE_PATH',
            error: 'Quarantined skill restore path is outside allowed roots',
          });
          continue;
        }
      } else {
        const isRootDir = allowedRoots.some(
          (r) => normalizeForPlatformCompare(r) === normalizeForPlatformCompare(dirPath),
        );
        if (isRootDir) {
          if (!filePath || !isInsideAllowedRoots(filePath, allowedRoots)) {
            results.push({
              ok: false,
              errorCode: 'UNSAFE_PATH',
              error: 'Refusing to delete a standard skill root directory',
            });
            continue;
          }
          entryKind = 'file';
          sourceToBackup = filePath;
          restoreTargetPath = filePath;
        } else if (!dirPath || !isInsideAllowedRoots(dirPath, allowedRoots)) {
          results.push({
            ok: false,
            errorCode: 'UNSAFE_PATH',
            error: 'Skill path is outside allowed skill directories',
          });
          continue;
        }
      }

      const lstat = await fsp.lstat(sourceToBackup);
      if (lstat.isSymbolicLink()) {
        results.push({
          ok: false,
          errorCode: 'SYMLINK_REJECTED',
          error: 'Refusing to delete a symbolic link',
        });
        continue;
      }

      // Create full directory/file snapshot before deletion
      const snapshotId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomUUID().slice(0, 8)}`;
      const snapshotDir = path.join(resolvedBackupRoot, snapshotId);
      await fsp.mkdir(snapshotDir, { recursive: true });

      let fileCount = 1;
      if (lstat.isDirectory()) {
        const treeBackupDir = path.join(snapshotDir, 'tree');
        fileCount = await copyDirSafe(sourceToBackup, treeBackupDir);
        await fsp.writeFile(
          path.join(snapshotDir, 'snapshot.json'),
          `${JSON.stringify(
            {
              type: 'directory',
              targetPath: restoreTargetPath,
              relativePath: target.relativePath || path.basename(restoreTargetPath),
              sourceRepo: target.sourceRepo || '',
              fileCount,
              reason: 'delete',
              createdAt: new Date().toISOString(),
            },
            null,
            2,
          )}\n`,
          'utf8',
        );
      } else {
        const content = await fsp.readFile(sourceToBackup, 'utf8');
        await fsp.writeFile(path.join(snapshotDir, 'content.bak'), content, 'utf8');
        await fsp.writeFile(
          path.join(snapshotDir, 'snapshot.json'),
          `${JSON.stringify(
            {
              type: 'file',
              targetPath: restoreTargetPath,
              relativePath: target.relativePath || path.basename(restoreTargetPath),
              sourceRepo: target.sourceRepo || '',
              reason: 'delete',
              createdAt: new Date().toISOString(),
            },
            null,
            2,
          )}\n`,
          'utf8',
        );
      }

      // Remove local skill directory / file (or entire quarantine container)
      if (inDisabledQuarantine && quarantineContainer) {
        await fsp.rm(quarantineContainer, { recursive: true, force: true });
      } else {
        await fsp.rm(sourceToBackup, { recursive: lstat.isDirectory(), force: true });
      }

      snapshotIds.push(snapshotId);
      results.push({
        ok: true,
        dirPath: restoreTargetPath,
        snapshotId,
        fileCount,
      });
    } catch (err) {
      results.push({
        ok: false,
        errorCode: 'DELETE_FAILED',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const failed = results.filter((r) => !r.ok).length;
  return {
    ok: failed === 0,
    results,
    snapshotIds,
  };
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
  const treeBackupDir = path.join(snapshotDir, 'tree');
  try {
    const meta = JSON.parse(await fsp.readFile(metaPath, 'utf8'));
    if (typeof meta.targetPath !== 'string' || !meta.targetPath.trim()) {
      return { ok: false, errorCode: 'UNSAFE_PATH', error: 'Snapshot target path is invalid' };
    }
    const targetPath = path.resolve(meta.targetPath);
    const allowedRoots = getAllAllowedSkillRoots({ homedir });
    if (!isInsideAllowedRoots(targetPath, allowedRoots)) {
      return {
        ok: false,
        errorCode: 'UNSAFE_PATH',
        error: 'Snapshot target path is outside allowed skill directories',
      };
    }

    // Directory-level snapshot restore (e.g. from deleteSkill)
    if (meta.type === 'directory' && fs.existsSync(treeBackupDir)) {
      const existingStat = await fsp.lstat(targetPath).catch(() => null);
      if (existingStat && existingStat.isSymbolicLink()) {
        return { ok: false, errorCode: 'UNSAFE_PATH', error: 'Refusing to rollback onto symlink' };
      }
      await fsp.mkdir(path.dirname(targetPath), { recursive: true });
      const stagingDir = `${targetPath}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.restore`;
      const backupExistingDir = `${targetPath}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.prev`;
      let movedExisting = false;
      try {
        await copyDirSafe(treeBackupDir, stagingDir);
        if (existingStat) {
          await fsp.rename(targetPath, backupExistingDir);
          movedExisting = true;
        }
        await fsp.rename(stagingDir, targetPath);
        if (movedExisting) {
          await fsp.rm(backupExistingDir, { recursive: true, force: true }).catch(() => {});
        }
      } catch (restoreErr) {
        if (movedExisting) {
          await fsp.rename(backupExistingDir, targetPath).catch(() => {});
        }
        await fsp.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
        throw restoreErr;
      }
      return {
        ok: true,
        targetPath,
        snapshotId,
        type: 'directory',
      };
    }

    // Single-file snapshot restore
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
  deleteSkill,
  getAllAllowedSkillRoots,
  getDefaultSkillTargets,
  getStandardScanRoots,
  installOrUpdateSkill,
  isInsideAllowedRoots,
  isPathSameOrInsideAllowedRoots,
  listSkillBackups,
  parseQuickMeta,
  readSkillFile,
  readSkillTree,
  rollbackSkill,
  scanStandardSkillDirectories,
  setSkillEnabled,
  sha256Text,
  wrapManagedSkillContent,
};

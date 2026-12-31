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
const SKILL_BASENAMES = new Set(['skill.md', 'agents.md', '.cursorrules', 'claude.md', 'mcp.json']);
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
      id: 'windsurf',
      label: 'Windsurf (~/.codeium/windsurf/skills)',
      dirPath: path.join(home, '.codeium', 'windsurf', 'skills'),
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
    { scope: 'windsurf', rootDir: path.join(home, '.codeium', 'windsurf', 'skills') },
    { scope: 'agents', rootDir: path.join(home, '.agents', 'skills') },
  ];
}

function isSkillAssetFile(fileName, relativePosixPath) {
  if (SKILL_BASENAMES.has(fileName.toLowerCase())) return true;
  if (/\.mdc?$/i.test(fileName)) {
    const normalizedPath = String(relativePosixPath || '').replace(/\\/g, '/');
    if (/(?:^|\/)rules\//i.test(normalizedPath)) return true;
    const skillsMatch = normalizedPath.match(/(?:^|\/)skills\/(.+)$/i);
    if (skillsMatch && !skillsMatch[1].includes('/')) return true;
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
  const allowedRoots = getAllAllowedSkillRoots({ homedir: options.homedir });
  const workspaceRoots = Array.isArray(options.workspaceRoots) ? options.workspaceRoots : [];
  const results = [];
  const seenPaths = new Set();

  async function walkDir(
    dirPath,
    rootDir,
    scope,
    depth,
    hiddenWhitelistOnly,
    inheritedSymlink = false,
    ancestorRealDirs = new Set(),
  ) {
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
      const entryIsSymlink = entry.isSymbolicLink();
      let isDir = entry.isDirectory();
      let isFile = entry.isFile();
      let resolvedRealPath = null;

      if (entryIsSymlink) {
        // Workspace roots never follow symlinks; standard roots only follow symlinks
        // whose realpath resolves inside allowed skill roots (e.g. ~/.agents/skills/<slug>).
        if (scope === 'workspace') continue;
        try {
          resolvedRealPath = await fsp.realpath(fullPath);
          if (!isCanonicalPathSameOrInsideRoots(resolvedRealPath, allowedRoots)) {
            continue;
          }
          const targetStat = await fsp.stat(resolvedRealPath);
          isDir = targetStat.isDirectory();
          isFile = targetStat.isFile();
        } catch {
          continue;
        }
      }

      if (isDir) {
        if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist') {
          continue;
        }
        const nextRealDir = resolvedRealPath || path.resolve(fullPath);
        if (ancestorRealDirs.has(nextRealDir)) continue;
        const nextAncestors = new Set(ancestorRealDirs);
        nextAncestors.add(nextRealDir);
        const nextSymlinkFlag = inheritedSymlink || entryIsSymlink;

        if (hiddenWhitelistOnly) {
          if (
            entry.name === '.claude' ||
            entry.name === '.cursor' ||
            entry.name === '.agents' ||
            entry.name === 'skills' ||
            entry.name === 'rules'
          ) {
            await walkDir(
              fullPath,
              rootDir,
              scope,
              depth + 1,
              false,
              nextSymlinkFlag,
              nextAncestors,
            );
          }
        } else {
          await walkDir(fullPath, rootDir, scope, depth + 1, false, nextSymlinkFlag, nextAncestors);
        }
        continue;
      }

      if (!isFile) continue;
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

      const logicalPath = path.resolve(fullPath);
      if (seenPaths.has(logicalPath)) continue;
      seenPaths.add(logicalPath);

      const isSymlink = Boolean(inheritedSymlink || entryIsSymlink);
      let canonicalPath = logicalPath;
      if (isSymlink) {
        try {
          canonicalPath = resolvedRealPath || (await fsp.realpath(fullPath));
        } catch {
          canonicalPath = logicalPath;
        }
      }

      const meta = parseQuickMeta(content, fullPath);
      const managed = isManagedExportContent(content);
      results.push({
        id: `local:${sha256Text(logicalPath).slice(0, 16)}`,
        scope,
        rootDir,
        filePath: logicalPath,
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
        isSymlink,
        canonicalPath,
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
      const disabledEntries = await scanDisabledSkillDirectory(
        disabledRoot,
        seenPaths,
        getAllAllowedSkillRoots({ homedir: options.homedir }),
      );
      for (const item of disabledEntries) {
        if (results.length >= MAX_LOCAL_SKILLS) break;
        results.push(item);
      }
    }
  }

  results.sort((a, b) => a.name.localeCompare(b.name));
  return results;
}

async function scanDisabledSkillDirectory(disabledRoot, seenPaths, allowedRoots) {
  const items = [];
  let entries;
  try {
    entries = await fsp.readdir(disabledRoot, { withFileTypes: true });
  } catch {
    return items;
  }
  let canonicalDisabledRoot;
  try {
    const rootLstat = await fsp.lstat(disabledRoot);
    if (rootLstat.isSymbolicLink() || !rootLstat.isDirectory()) return items;
    canonicalDisabledRoot = await fsp.realpath(disabledRoot);
  } catch {
    return items;
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const containerDir = path.join(disabledRoot, entry.name);
    try {
      const containerLstat = await fsp.lstat(containerDir);
      if (containerLstat.isSymbolicLink() || !containerLstat.isDirectory()) continue;
      const canonicalContainer = await fsp.realpath(containerDir);
      if (!isPathStrictlyInside(canonicalDisabledRoot, canonicalContainer)) continue;
    } catch {
      continue;
    }
    const manifestPath = path.join(containerDir, 'manifest.json');
    let manifest;
    try {
      const manifestLstat = await fsp.lstat(manifestPath);
      if (manifestLstat.isSymbolicLink() || !manifestLstat.isFile()) continue;
      manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
    } catch {
      continue;
    }
    if (!manifest || typeof manifest.originalDir !== 'string') continue;
    if (
      !Array.isArray(allowedRoots) ||
      !isPathSameOrInsideAllowedRoots(manifest.originalDir, allowedRoots)
    ) {
      continue;
    }

    const payloadDir = path.join(containerDir, 'skill');
    try {
      const payloadLstat = await fsp.lstat(payloadDir);
      if (payloadLstat.isSymbolicLink() || !payloadLstat.isDirectory()) continue;
      const canonicalPayload = await fsp.realpath(payloadDir);
      if (!isPathStrictlyInside(canonicalDisabledRoot, canonicalPayload)) continue;
    } catch {
      continue;
    }

    const entryKind = manifest.entryKind === 'file' ? 'file' : 'dir';
    let entryFilePath = null;
    if (entryKind === 'file') {
      const safeFileName = normalizeSafeEntryFileName(manifest.entryFileName);
      if (!safeFileName) continue;
      const candidate = path.join(payloadDir, safeFileName);
      if (await pathExistsLstat(candidate)) {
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
      snapshots.push({ ...meta, id: entry.name });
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
    const canonicalRoot = resolveCanonicalWithExistingAncestor(resolvedRoot);
    if (!canonicalRoot) return false;
    if (!isPathStrictlyInside(canonicalRoot, canonicalCandidate)) return false;
    if (isPathStrictlyInside(resolvedRoot, resolvedCandidate)) {
      return !hasSymlinkWithinRelativePath(resolvedRoot, resolvedCandidate);
    }
    return !hasSymlinkWithinRelativePath(canonicalRoot, canonicalCandidate);
  });
}

function isPathSameOrInsideAllowedRoots(candidatePath, allowedRoots) {
  if (typeof candidatePath !== 'string' || !candidatePath.trim()) return false;
  const resolvedCandidate = path.resolve(candidatePath);
  const canonicalCandidate = resolveCanonicalWithExistingAncestor(resolvedCandidate);
  if (!canonicalCandidate) return false;
  return allowedRoots.some((rootDir) => {
    const resolvedRoot = path.resolve(rootDir);
    const canonicalRoot = resolveCanonicalWithExistingAncestor(resolvedRoot);
    if (!canonicalRoot) return false;
    if (!isPathSameOrInside(canonicalRoot, canonicalCandidate)) return false;
    if (isPathSameOrInside(resolvedRoot, resolvedCandidate)) {
      return !hasSymlinkWithinRelativePath(resolvedRoot, resolvedCandidate);
    }
    return !hasSymlinkWithinRelativePath(canonicalRoot, canonicalCandidate);
  });
}

function isCanonicalPathSameOrInsideRoots(realPath, allowedRoots) {
  return allowedRoots.some((rootDir) => {
    const canonicalRoot = resolveCanonicalWithExistingAncestor(rootDir);
    if (!canonicalRoot) return false;
    return isPathSameOrInside(canonicalRoot, realPath);
  });
}

async function tryUnlinkAllowedSymlink(linkPath, allowedRoots) {
  const resolvedLink = path.resolve(linkPath);
  const parentDir = path.dirname(resolvedLink);
  if (!isPathSameOrInsideAllowedRoots(parentDir, allowedRoots)) return false;
  const linkReal = await fsp.realpath(resolvedLink).catch(() => null);
  if (linkReal && !isCanonicalPathSameOrInsideRoots(linkReal, allowedRoots)) return false;
  await fsp.unlink(resolvedLink);
  return true;
}

async function unlinkAllowedSymlinkTarget(candidatePath, allowedRoots) {
  if (!candidatePath) return null;
  let stat;
  try {
    stat = await fsp.lstat(candidatePath);
  } catch {
    return null;
  }
  if (!stat.isSymbolicLink()) return null;
  return (await tryUnlinkAllowedSymlink(candidatePath, allowedRoots)) ? 'unlinked' : 'rejected';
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

function normalizeSafeEntryFileName(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..') return null;
  if (trimmed.includes('\0') || trimmed.includes('/') || trimmed.includes('\\')) return null;
  return trimmed;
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
  let entryCount = 0;
  let truncated = false;

  async function walk(currentDir, depth) {
    if (depth > MAX_TREE_DEPTH || entryCount >= MAX_TREE_ENTRIES) {
      truncated = true;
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
      if (entryCount >= MAX_TREE_ENTRIES) {
        truncated = true;
        break;
      }
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (IGNORED_TREE_DIRS.has(entry.name)) continue;
        entryCount += 1;
        const fullDir = path.join(currentDir, entry.name);
        try {
          const dirLstat = await fsp.lstat(fullDir);
          if (dirLstat.isSymbolicLink() || !dirLstat.isDirectory()) continue;
          const realDir = await fsp.realpath(fullDir);
          if (!isPathSameOrInside(realRoot, realDir)) continue;
        } catch {
          continue;
        }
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
      entryCount += 1;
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
  if (buffer.byteLength > maxBytes) {
    return {
      ok: false,
      errorCode: 'FILE_TOO_LARGE',
      error: `File exceeds preview limit (${maxBytes} bytes)`,
      sizeBytes: buffer.byteLength,
    };
  }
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
  try {
    await fsp.lstat(destDir);
    throw Object.assign(new Error(`Destination already exists: ${destDir}`), { code: 'EEXIST' });
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err;
  }
  await fsp.mkdir(destDir, { recursive: true });
  const entries = await fsp.readdir(srcDir, { withFileTypes: true });
  let copiedFiles = 0;
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isSymbolicLink()) {
      const linkTarget = await fsp.readlink(srcPath);
      let linkType;
      if (process.platform === 'win32') {
        try {
          linkType = (await fsp.stat(srcPath)).isDirectory() ? 'dir' : 'file';
        } catch {
          linkType = 'file';
        }
      }
      await fsp.symlink(linkTarget, destPath, linkType);
      copiedFiles += 1;
    } else if (entry.isDirectory()) {
      copiedFiles += await copyDirSafe(srcPath, destPath);
    } else if (entry.isFile()) {
      await fsp.copyFile(srcPath, destPath, fs.constants.COPYFILE_EXCL);
      copiedFiles += 1;
    }
  }
  return copiedFiles;
}

async function countCopyEntries(dirPath) {
  const entries = await fsp.readdir(dirPath, { withFileTypes: true });
  let count = 0;
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isSymbolicLink()) {
      count += 1;
    } else if (entry.isDirectory()) {
      count += await countCopyEntries(full);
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
  try {
    await fsp.lstat(destPath);
    throw Object.assign(new Error(`Destination already exists: ${destPath}`), { code: 'EEXIST' });
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err;
  }
  // Cross-device fallback: copy -> verify -> remove
  if (isDir) {
    try {
      const expectedFiles = await countCopyEntries(srcPath);
      const copiedFiles = await copyDirSafe(srcPath, destPath);
      if (copiedFiles !== expectedFiles) {
        throw new Error('Cross-device directory copy verification failed');
      }
      await fsp.rm(srcPath, { recursive: true, force: true });
    } catch (err) {
      await fsp.rm(destPath, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
  } else {
    try {
      const srcStat = await fsp.stat(srcPath);
      await fsp.copyFile(srcPath, destPath, fs.constants.COPYFILE_EXCL);
      const destStat = await fsp.stat(destPath);
      if (destStat.size !== srcStat.size) {
        throw new Error('Cross-device file copy verification failed');
      }
      await fsp.rm(srcPath, { force: true });
    } catch (err) {
      await fsp.rm(destPath, { force: true }).catch(() => {});
      throw err;
    }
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
        const containerLstat = await fsp.lstat(containerDir);
        if (containerLstat.isSymbolicLink() || !containerLstat.isDirectory()) {
          results.push({
            ok: false,
            errorCode: 'UNSAFE_PATH',
            error: 'Disabled container must be a real directory',
          });
          continue;
        }
        const canonicalDisabledRoot = await fsp.realpath(resolvedDisabledRoot);
        const canonicalContainer = await fsp.realpath(containerDir);
        if (!isPathStrictlyInside(canonicalDisabledRoot, canonicalContainer)) {
          results.push({
            ok: false,
            errorCode: 'UNSAFE_PATH',
            error: 'Disabled container escapes quarantine root',
          });
          continue;
        }
        const manifestPath = path.join(containerDir, 'manifest.json');
        const manifestLstat = await fsp.lstat(manifestPath);
        if (manifestLstat.isSymbolicLink() || !manifestLstat.isFile()) {
          results.push({
            ok: false,
            errorCode: 'UNSAFE_PATH',
            error: 'Disabled manifest must be a regular file',
          });
          continue;
        }
        const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
        const originalDir = path.resolve(String(manifest.originalDir || ''));
        const payloadDir = path.join(containerDir, 'skill');
        const payloadLstat = await fsp.lstat(payloadDir);
        if (payloadLstat.isSymbolicLink() || !payloadLstat.isDirectory()) {
          results.push({
            ok: false,
            errorCode: 'UNSAFE_PATH',
            error: 'Disabled skill payload must be a real directory',
          });
          continue;
        }
        const canonicalPayload = await fsp.realpath(payloadDir);
        if (!isPathStrictlyInside(canonicalContainer, canonicalPayload)) {
          results.push({
            ok: false,
            errorCode: 'UNSAFE_PATH',
            error: 'Disabled skill payload escapes quarantine container',
          });
          continue;
        }
        const entryKind = manifest.entryKind === 'file' ? 'file' : 'dir';
        if (entryKind === 'file') {
          const safeFileName = normalizeSafeEntryFileName(manifest.entryFileName);
          if (!safeFileName) {
            results.push({
              ok: false,
              errorCode: 'UNSAFE_PATH',
              error: 'Disabled skill file name is invalid',
            });
            continue;
          }
          const srcFile = path.join(payloadDir, safeFileName);
          const srcLstat = await fsp.lstat(srcFile);
          if (srcLstat.isSymbolicLink() || !srcLstat.isFile()) {
            results.push({
              ok: false,
              errorCode: 'UNSAFE_PATH',
              error: 'Disabled skill file must be a regular file',
            });
            continue;
          }
          const canonicalSrc = await fsp.realpath(srcFile);
          if (!isPathStrictlyInside(canonicalPayload, canonicalSrc)) {
            results.push({
              ok: false,
              errorCode: 'UNSAFE_PATH',
              error: 'Disabled skill file escapes quarantine payload',
            });
            continue;
          }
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
          await fsp.rm(containerDir, { recursive: true, force: true }).catch(() => {});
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
          await fsp.rm(containerDir, { recursive: true, force: true }).catch(() => {});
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
        let entryFileName;

        if (isRootDir) {
          // Skill file lives directly in a standard root (e.g. ~/.cursor/rules/foo.mdc)
          if (!filePath) {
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
          const expectedFileName = path.basename(filePath);
          if (target.fileName !== undefined) {
            const providedFileName = normalizeSafeEntryFileName(target.fileName);
            if (!providedFileName || providedFileName !== expectedFileName) {
              results.push({
                ok: false,
                errorCode: 'UNSAFE_PATH',
                error: 'Skill file name does not match target file',
              });
              continue;
            }
          }
          entryFileName = expectedFileName;
        } else if (!dirPath) {
          results.push({
            ok: false,
            errorCode: 'UNSAFE_PATH',
            error: 'Skill directory is outside allowed skill directories',
          });
          continue;
        }

        const symlinkOutcome = await unlinkAllowedSymlinkTarget(sourceToMove, allowedRoots);
        if (symlinkOutcome === 'unlinked') {
          results.push({
            ok: true,
            enabled: false,
            mode: 'unlinked',
            dirPath: sourceToMove,
            targetPath: sourceToMove,
          });
          continue;
        }
        if (symlinkOutcome === 'rejected') {
          results.push({
            ok: false,
            errorCode: 'SYMLINK_REJECTED',
            error: 'Refusing to disable a symbolic link',
          });
          continue;
        }

        if (
          isRootDir
            ? !isInsideAllowedRoots(filePath, allowedRoots)
            : !isInsideAllowedRoots(dirPath, allowedRoots)
        ) {
          results.push({
            ok: false,
            errorCode: 'UNSAFE_PATH',
            error: isRootDir
              ? 'Refusing to disable a standard skill root directory'
              : 'Skill directory is outside allowed skill directories',
          });
          continue;
        }

        const lstat = await fsp.lstat(sourceToMove);
        if (entryKind === 'file' ? !lstat.isFile() : !lstat.isDirectory()) {
          results.push({
            ok: false,
            errorCode: 'UNSAFE_PATH',
            error: 'Skill target type does not match manifest entry kind',
          });
          continue;
        }

        const inferred = inferScopeForPath(sourceToMove, homedir);
        const scope = inferred?.scope || 'claude';
        const rootDir = inferred?.rootDir || path.dirname(originalDir);
        const slugBase = path
          .basename(entryKind === 'file' ? entryFileName || 'skill' : originalDir)
          .replace(/[^A-Za-z0-9._-]+/g, '-')
          .replace(/^-+|-+$/g, '');
        const disabledId = `${slugBase || 'skill'}-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;
        const containerDir = path.join(resolvedDisabledRoot, disabledId);
        const payloadDir = path.join(containerDir, 'skill');

        await fsp.mkdir(containerDir, { recursive: true });
        try {
          if (entryKind === 'file') {
            await fsp.mkdir(payloadDir, { recursive: true });
            await movePathAtomic(sourceToMove, path.join(payloadDir, entryFileName), false);
          } else {
            await movePathAtomic(sourceToMove, payloadDir, true);
          }
        } catch (moveErr) {
          await fsp.rm(containerDir, { recursive: true, force: true }).catch(() => {});
          throw moveErr;
        }

        const manifest = {
          id: disabledId,
          entryKind,
          entryFileName: entryKind === 'file' ? entryFileName : undefined,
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
          let restored = false;
          try {
            if (entryKind === 'file') {
              await movePathAtomic(path.join(payloadDir, entryFileName), sourceToMove, false);
            } else {
              await movePathAtomic(payloadDir, sourceToMove, true);
            }
            restored = true;
          } catch {
            restored = false;
          }
          if (restored) {
            await fsp.rm(containerDir, { recursive: true, force: true }).catch(() => {});
          }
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
        const containerLstat = await fsp.lstat(quarantineContainer);
        if (containerLstat.isSymbolicLink() || !containerLstat.isDirectory()) {
          results.push({
            ok: false,
            errorCode: 'UNSAFE_PATH',
            error: 'Quarantine container must be a real directory',
          });
          continue;
        }
        const canonicalDisabledRoot = await fsp.realpath(resolvedDisabledRoot);
        const canonicalContainer = await fsp.realpath(quarantineContainer);
        if (!isPathStrictlyInside(canonicalDisabledRoot, canonicalContainer)) {
          results.push({ ok: false, errorCode: 'UNSAFE_PATH', error: 'Quarantine path escape' });
          continue;
        }
        const manifestPath = path.join(quarantineContainer, 'manifest.json');
        const manifestLstat = await fsp.lstat(manifestPath);
        if (manifestLstat.isSymbolicLink() || !manifestLstat.isFile()) {
          results.push({
            ok: false,
            errorCode: 'UNSAFE_PATH',
            error: 'Quarantine manifest must be a regular file',
          });
          continue;
        }
        const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
        inDisabledQuarantine = true;
        entryKind = manifest.entryKind === 'file' ? 'file' : 'dir';
        const payloadDir = path.join(quarantineContainer, 'skill');
        const payloadLstat = await fsp.lstat(payloadDir);
        if (payloadLstat.isSymbolicLink() || !payloadLstat.isDirectory()) {
          results.push({
            ok: false,
            errorCode: 'UNSAFE_PATH',
            error: 'Quarantine payload must be a real directory',
          });
          continue;
        }
        const canonicalPayload = await fsp.realpath(payloadDir);
        if (!isPathStrictlyInside(canonicalContainer, canonicalPayload)) {
          results.push({ ok: false, errorCode: 'UNSAFE_PATH', error: 'Quarantine path escape' });
          continue;
        }
        if (entryKind === 'file') {
          const safeFileName = normalizeSafeEntryFileName(manifest.entryFileName);
          if (!safeFileName) {
            results.push({
              ok: false,
              errorCode: 'UNSAFE_PATH',
              error: 'Quarantined skill file name is invalid',
            });
            continue;
          }
          sourceToBackup = path.join(payloadDir, safeFileName);
          restoreTargetPath = path.join(path.resolve(manifest.originalDir), safeFileName);
        } else {
          sourceToBackup = payloadDir;
          restoreTargetPath = path.resolve(manifest.originalDir);
        }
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
          if (!filePath) {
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
        } else if (!dirPath) {
          results.push({
            ok: false,
            errorCode: 'UNSAFE_PATH',
            error: 'Skill path is outside allowed skill directories',
          });
          continue;
        }

        const symlinkOutcome = await unlinkAllowedSymlinkTarget(sourceToBackup, allowedRoots);
        if (symlinkOutcome === 'unlinked') {
          results.push({
            ok: true,
            mode: 'unlinked',
            dirPath: restoreTargetPath,
            targetPath: restoreTargetPath,
          });
          continue;
        }
        if (symlinkOutcome === 'rejected') {
          results.push({
            ok: false,
            errorCode: 'SYMLINK_REJECTED',
            error: 'Refusing to delete a symbolic link',
          });
          continue;
        }

        if (
          isRootDir
            ? !isInsideAllowedRoots(filePath, allowedRoots)
            : !isInsideAllowedRoots(dirPath, allowedRoots)
        ) {
          results.push({
            ok: false,
            errorCode: 'UNSAFE_PATH',
            error: isRootDir
              ? 'Refusing to delete a standard skill root directory'
              : 'Skill path is outside allowed skill directories',
          });
          continue;
        }
      }

      const lstat = await fsp.lstat(sourceToBackup);
      if (lstat.isSymbolicLink()) {
        if (await tryUnlinkAllowedSymlink(sourceToBackup, allowedRoots)) {
          results.push({
            ok: true,
            mode: 'unlinked',
            dirPath: restoreTargetPath,
            targetPath: restoreTargetPath,
          });
          continue;
        }
        results.push({
          ok: false,
          errorCode: 'SYMLINK_REJECTED',
          error: 'Refusing to delete a symbolic link',
        });
        continue;
      }
      if (entryKind === 'file' && !lstat.isFile()) {
        results.push({
          ok: false,
          errorCode: 'UNSAFE_PATH',
          error: 'Skill file target is not a regular file',
        });
        continue;
      }
      if (entryKind === 'dir' && !lstat.isDirectory()) {
        results.push({
          ok: false,
          errorCode: 'UNSAFE_PATH',
          error: 'Skill directory target is not a directory',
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
    const snapshotLstat = await fsp.lstat(snapshotDir);
    if (snapshotLstat.isSymbolicLink() || !snapshotLstat.isDirectory()) {
      return { ok: false, errorCode: 'INVALID_SNAPSHOT', error: 'Snapshot must be a directory' };
    }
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
      const treeLstat = await fsp.lstat(treeBackupDir);
      if (treeLstat.isSymbolicLink() || !treeLstat.isDirectory()) {
        return {
          ok: false,
          errorCode: 'INVALID_SNAPSHOT',
          error: 'Snapshot tree must be a directory',
        };
      }
      const existingStat = await fsp.lstat(targetPath).catch(() => null);
      if (existingStat && existingStat.isSymbolicLink()) {
        return { ok: false, errorCode: 'UNSAFE_PATH', error: 'Refusing to rollback onto symlink' };
      }
      if (existingStat && meta.reason === 'delete') {
        return {
          ok: false,
          errorCode: 'TARGET_EXISTS',
          targetPath,
          error: 'Refusing to overwrite an existing skill directory during delete rollback',
        };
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
    const contentLstat = await fsp.lstat(contentPath);
    if (contentLstat.isSymbolicLink() || !contentLstat.isFile()) {
      return { ok: false, errorCode: 'INVALID_SNAPSHOT', error: 'Snapshot content is invalid' };
    }
    const previousContent = await fsp.readFile(contentPath, 'utf8');
    const lstat = await fsp.lstat(targetPath).catch(() => null);
    if (lstat && (lstat.isSymbolicLink() || !lstat.isFile())) {
      return { ok: false, errorCode: 'UNSAFE_PATH', error: 'Refusing to rollback onto symlink' };
    }
    if (lstat && meta.reason === 'delete') {
      return {
        ok: false,
        errorCode: 'TARGET_EXISTS',
        targetPath,
        error: 'Refusing to overwrite an existing skill file during delete rollback',
      };
    }
    await fsp.mkdir(path.dirname(targetPath), { recursive: true });
    const tempPath = `${targetPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    const backupExistingPath = `${targetPath}.${process.pid}.${crypto.randomUUID()}.prev`;
    await fsp.writeFile(tempPath, previousContent, 'utf8');
    let movedExisting = false;
    try {
      if (lstat) {
        await fsp.rename(targetPath, backupExistingPath);
        movedExisting = true;
      }
      await fsp.rename(tempPath, targetPath);
      if (movedExisting) {
        await fsp.rm(backupExistingPath, { force: true }).catch(() => {});
      }
    } catch (restoreErr) {
      if (movedExisting) {
        await fsp.rename(backupExistingPath, targetPath).catch(() => {});
      }
      await fsp.rm(tempPath, { force: true }).catch(() => {});
      throw restoreErr;
    }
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

/**
 * Toggle injection of a local Skill into a specific Agent directory (claude/codex/cursor/windsurf/agents).
 * Uses canonical store (~/.agents/skills/<slug>) + symlink when enabling (with safe copy fallback on Windows EPERM),
 * and when disabling removes only that Agent's symlink/copy—or quarantines the last remaining real copy so no data is lost.
 */
async function setAgentInjection({
  skillSlug,
  sourceDirPath,
  sourceFilePath,
  agentId,
  enabled,
  name,
  disabledId,
  disabledRoot,
  homedir,
  forceCopyFallback = false,
}) {
  const safeSlug = normalizeSafeEntryFileName(skillSlug);
  if (!safeSlug) {
    return { ok: false, errorCode: 'INVALID_SLUG', error: 'Valid skill slug is required' };
  }
  const targets = getDefaultSkillTargets({ homedir });
  const targetAgent = targets.find((t) => t.id === agentId);
  if (!targetAgent) {
    return { ok: false, errorCode: 'INVALID_AGENT', error: `Unknown agent target: ${agentId}` };
  }

  const home = typeof homedir === 'function' ? homedir() : os.homedir();
  const allowedRoots = getAllAllowedSkillRoots({ homedir });
  const isSafeAgentRoot = (rootDir) =>
    isPathSameOrInsideAllowedRoots(rootDir, allowedRoots) &&
    !hasSymlinkWithinRelativePath(home, rootDir);
  const agentsTarget = targets.find((t) => t.id === 'agents');
  const canonicalStoreDir = path.join(agentsTarget.dirPath, safeSlug);
  const agentMatchRoots = [targetAgent.dirPath];
  if (agentId === 'cursor') {
    const cursorScanRoot = getStandardScanRoots({ homedir }).find(
      (r) => r.scope === 'cursor',
    )?.rootDir;
    if (
      cursorScanRoot &&
      normalizeForPlatformCompare(cursorScanRoot) !==
        normalizeForPlatformCompare(targetAgent.dirPath)
    ) {
      agentMatchRoots.push(cursorScanRoot);
    }
  }

  if (enabled) {
    // If the skill is currently quarantined for this exact agent, verify manifest.json before re-enabling.
    if (disabledId && disabledRoot) {
      let matchesCurrentAgent = false;
      if (
        typeof disabledId === 'string' &&
        SNAPSHOT_ID_RE.test(disabledId) &&
        !disabledId.includes('..')
      ) {
        try {
          const resolvedDisabledRoot = path.resolve(disabledRoot);
          const containerDir = path.resolve(resolvedDisabledRoot, disabledId);
          if (
            path.dirname(containerDir) === resolvedDisabledRoot &&
            isPathStrictlyInside(resolvedDisabledRoot, containerDir)
          ) {
            const manifestPath = path.join(containerDir, 'manifest.json');
            const manifestLstat = await fsp.lstat(manifestPath);
            if (!manifestLstat.isSymbolicLink() && manifestLstat.isFile()) {
              const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
              const originalDir =
                typeof manifest.originalDir === 'string' && manifest.originalDir.trim()
                  ? path.resolve(manifest.originalDir)
                  : '';
              if (
                originalDir &&
                agentMatchRoots.some((root) => isPathSameOrInside(root, originalDir))
              ) {
                matchesCurrentAgent = true;
              }
            }
          }
        } catch {
          matchesCurrentAgent = false;
        }
      }

      if (matchesCurrentAgent) {
        const reEnable = await setSkillEnabled({
          targets: { disabledId },
          enabled: true,
          disabledRoot,
          homedir,
        });
        if (reEnable.ok && reEnable.succeeded > 0) {
          const restoredPath = reEnable.results[0]?.targetPath || reEnable.results[0]?.dirPath;
          if (
            restoredPath &&
            agentMatchRoots.some((root) => isPathSameOrInside(root, restoredPath))
          ) {
            return {
              ok: true,
              agentId,
              enabled: true,
              mode: 'copy',
              targetPath: restoredPath,
              canonicalPath: restoredPath,
            };
          }
        }
      }
    }

    // Resolve source directory/file
    let resolvedSource = null;
    let isSourceFile = false;
    const candidateSources = [
      canonicalStoreDir,
      typeof sourceDirPath === 'string' && sourceDirPath.trim() ? path.resolve(sourceDirPath) : '',
      typeof sourceFilePath === 'string' && sourceFilePath.trim()
        ? path.resolve(sourceFilePath)
        : '',
    ].filter(Boolean);

    for (const candidate of candidateSources) {
      if (!isPathSameOrInsideAllowedRoots(candidate, allowedRoots)) {
        // Also check if symlink points inside allowed roots
        try {
          const rp = await fsp.realpath(candidate);
          if (!isCanonicalPathSameOrInsideRoots(rp, allowedRoots)) continue;
        } catch {
          continue;
        }
      }
      try {
        const realSource = await fsp.realpath(candidate);
        if (!isCanonicalPathSameOrInsideRoots(realSource, allowedRoots)) continue;
        const st = await fsp.stat(realSource);
        // Never use a standard root directory itself as a skill directory source
        const isRootDir = allowedRoots.some(
          (r) => normalizeForPlatformCompare(r) === normalizeForPlatformCompare(realSource),
        );
        if (isRootDir) continue;
        if (st.isDirectory()) {
          resolvedSource = realSource;
          isSourceFile = false;
          break;
        }
        if (st.isFile()) {
          resolvedSource = realSource;
          isSourceFile = true;
          break;
        }
      } catch {
        // try next candidate
      }
    }

    if (!resolvedSource) {
      return {
        ok: false,
        errorCode: 'SOURCE_NOT_FOUND',
        error: 'Unable to locate canonical source for skill injection',
      };
    }

    if (!isSafeAgentRoot(targetAgent.dirPath)) {
      return {
        ok: false,
        errorCode: 'UNSAFE_PATH',
        error: 'Injection target directory escapes allowed roots',
      };
    }
    await fsp.mkdir(targetAgent.dirPath, { recursive: true });
    const targetName = isSourceFile ? path.basename(resolvedSource) : safeSlug;
    const targetPath = path.join(targetAgent.dirPath, targetName);
    const existingTargetLstat = await fsp.lstat(targetPath).catch(() => null);
    if (existingTargetLstat?.isSymbolicLink()) {
      const existingTargetReal = await fsp.realpath(targetPath).catch(() => null);
      if (!existingTargetReal) {
        // Repair a dangling link left behind by an interrupted or external move.
        await fsp.unlink(targetPath);
      } else if (
        normalizeForPlatformCompare(existingTargetReal) ===
        normalizeForPlatformCompare(resolvedSource)
      ) {
        return {
          ok: true,
          agentId,
          enabled: true,
          mode: 'already_injected',
          targetPath,
          canonicalPath: resolvedSource,
        };
      } else {
        return {
          ok: false,
          errorCode: 'TARGET_EXISTS',
          error: 'Another symbolic link already exists at the injection target',
        };
      }
    }
    if (!isInsideAllowedRoots(targetPath, allowedRoots)) {
      return {
        ok: false,
        errorCode: 'UNSAFE_PATH',
        error: 'Injection target escapes allowed roots',
      };
    }

    if (await pathExistsLstat(targetPath)) {
      return {
        ok: true,
        agentId,
        enabled: true,
        mode: 'already_injected',
        targetPath,
        canonicalPath: resolvedSource,
      };
    }

    // Create symlink to canonical source (fallback to managed copy if symlink not permitted)
    let mode = 'symlink';
    try {
      if (forceCopyFallback) {
        throw Object.assign(new Error('Forced copy fallback'), { code: 'EPERM' });
      }
      const symlinkType = isSourceFile ? 'file' : process.platform === 'win32' ? 'junction' : 'dir';
      await fsp.symlink(resolvedSource, targetPath, symlinkType);
    } catch (err) {
      const code = err && err.code;
      if (code === 'EPERM' || code === 'EACCES' || code === 'ENOSYS' || forceCopyFallback) {
        mode = 'copy';
        if (isSourceFile) {
          await fsp.copyFile(resolvedSource, targetPath, fs.constants.COPYFILE_EXCL);
        } else {
          await copyDirSafe(resolvedSource, targetPath);
        }
      } else {
        return {
          ok: false,
          errorCode: 'INJECT_FAILED',
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    return {
      ok: true,
      agentId,
      enabled: true,
      mode,
      targetPath,
      canonicalPath: resolvedSource,
    };
  }

  // Disabling injection for this specific agent
  if (!isSafeAgentRoot(targetAgent.dirPath)) {
    return {
      ok: false,
      errorCode: 'UNSAFE_PATH',
      error: 'Agent target directory escapes allowed roots',
    };
  }

  const candidateTargets = [];
  const pushCandidateIfInside = (rawPath) => {
    if (typeof rawPath !== 'string' || !rawPath.trim()) return;
    const p = path.resolve(rawPath);
    const matchedRoot = agentMatchRoots.find((root) => isPathStrictlyInside(root, p));
    if (matchedRoot) {
      candidateTargets.push({ candidate: p, rootDir: matchedRoot });
    }
  };
  pushCandidateIfInside(sourceDirPath);
  pushCandidateIfInside(sourceFilePath);
  candidateTargets.push({
    candidate: path.join(targetAgent.dirPath, safeSlug),
    rootDir: targetAgent.dirPath,
  });

  let targetPath = null;
  let targetLstat = null;
  for (const { candidate, rootDir } of candidateTargets) {
    if (
      allowedRoots.some(
        (allowedRoot) =>
          normalizeForPlatformCompare(allowedRoot) === normalizeForPlatformCompare(candidate),
      )
    ) {
      // Never treat a shared root directory itself (e.g. ~/.cursor/rules) as a skill target.
      continue;
    }
    if (
      !isSafeAgentRoot(rootDir) ||
      hasSymlinkWithinRelativePath(rootDir, path.dirname(candidate))
    ) {
      return {
        ok: false,
        errorCode: 'UNSAFE_PATH',
        error: 'Skill parent directory contains symlink or escapes allowed roots',
      };
    }
    try {
      const st = await fsp.lstat(candidate);
      targetPath = candidate;
      targetLstat = st;
      break;
    } catch {
      // try next
    }
  }

  if (!targetPath || !targetLstat) {
    return {
      ok: true,
      agentId,
      enabled: false,
      mode: 'removed',
    };
  }

  // If it's a symlink, simply unlink it—canonical source and other agents remain untouched!
  if (targetLstat.isSymbolicLink()) {
    await fsp.unlink(targetPath);
    return {
      ok: true,
      agentId,
      enabled: false,
      mode: 'removed',
      targetPath,
    };
  }

  // Non-symlink target must strictly reside inside allowed roots
  if (!isInsideAllowedRoots(targetPath, allowedRoots)) {
    return {
      ok: false,
      errorCode: 'UNSAFE_PATH',
      error: 'Skill target escapes allowed roots',
    };
  }

  // Real directory or real file: check if any OTHER agent has an enabled real copy or dependent symlink
  const targetReal = await fsp.realpath(targetPath).catch(() => targetPath);
  const targetIsFile = targetLstat.isFile();
  const targetEntryName = targetIsFile ? path.basename(targetPath) : safeSlug;
  let hasOtherRealCopy = false;
  const dependentSymlinks = [];

  for (const other of targets) {
    if (other.id === agentId) continue;
    const otherCandidate = path.join(other.dirPath, targetEntryName);
    try {
      const otherLstat = await fsp.lstat(otherCandidate);
      if (otherLstat.isSymbolicLink()) {
        const otherReal = await fsp.realpath(otherCandidate).catch(() => null);
        if (
          otherReal &&
          normalizeForPlatformCompare(otherReal) === normalizeForPlatformCompare(targetReal)
        ) {
          dependentSymlinks.push({ agent: other, linkPath: otherCandidate });
        }
      } else {
        const otherReal = await fsp.realpath(otherCandidate).catch(() => otherCandidate);
        if (normalizeForPlatformCompare(otherReal) !== normalizeForPlatformCompare(targetReal)) {
          hasOtherRealCopy = true;
        }
      }
    } catch {
      // not present in this other agent
    }
  }

  const repointSymlink = async (linkPath, newTargetReal) => {
    await fsp.unlink(linkPath);
    const symlinkType = targetIsFile ? 'file' : process.platform === 'win32' ? 'junction' : 'dir';
    try {
      if (forceCopyFallback) {
        throw Object.assign(new Error('Forced copy fallback'), { code: 'EPERM' });
      }
      await fsp.symlink(newTargetReal, linkPath, symlinkType);
    } catch (err) {
      const code = err && err.code;
      if (code === 'EPERM' || code === 'EACCES' || code === 'ENOSYS' || forceCopyFallback) {
        if (targetIsFile) {
          await fsp.copyFile(newTargetReal, linkPath, fs.constants.COPYFILE_EXCL);
        } else {
          await copyDirSafe(newTargetReal, linkPath);
        }
      } else {
        throw err;
      }
    }
  };

  if (dependentSymlinks.length > 0) {
    let newCanonicalReal;
    let remainingDependents = dependentSymlinks;

    if (agentId === 'agents') {
      // Disabling canonical store while other agents symlink to it: promote first dependent agent to real copy
      const promoted = dependentSymlinks[0];
      if (
        !isSafeAgentRoot(promoted.agent.dirPath) ||
        hasSymlinkWithinRelativePath(promoted.agent.dirPath, path.dirname(promoted.linkPath))
      ) {
        return {
          ok: false,
          errorCode: 'UNSAFE_PATH',
          error: 'Dependent agent target escapes allowed roots',
        };
      }
      await fsp.unlink(promoted.linkPath);
      await movePathAtomic(targetPath, promoted.linkPath, !targetIsFile);
      newCanonicalReal = await fsp.realpath(promoted.linkPath);
      remainingDependents = dependentSymlinks.slice(1);
    } else {
      // Migrate targetReal to canonicalStoreDir (~/.agents/skills/<slug>) before removing targetPath
      if (!isSafeAgentRoot(agentsTarget.dirPath)) {
        return {
          ok: false,
          errorCode: 'UNSAFE_PATH',
          error: 'Canonical store directory escapes allowed roots',
        };
      }
      await fsp.mkdir(agentsTarget.dirPath, { recursive: true });
      const canonicalDest = targetIsFile
        ? path.join(agentsTarget.dirPath, targetEntryName)
        : canonicalStoreDir;
      const canonicalDepIdx = dependentSymlinks.findIndex(
        (d) =>
          normalizeForPlatformCompare(d.linkPath) === normalizeForPlatformCompare(canonicalDest),
      );
      if (canonicalDepIdx >= 0) {
        await fsp.unlink(canonicalDest);
        remainingDependents = dependentSymlinks.filter((_, idx) => idx !== canonicalDepIdx);
      }

      if (await pathExistsLstat(canonicalDest)) {
        // Canonical store already has an independent real copy
        newCanonicalReal = await fsp.realpath(canonicalDest);
        await fsp.rm(targetPath, { recursive: targetLstat.isDirectory(), force: true });
      } else {
        await movePathAtomic(targetPath, canonicalDest, !targetIsFile);
        newCanonicalReal = await fsp.realpath(canonicalDest);
      }
    }

    for (const dep of remainingDependents) {
      if (
        !isSafeAgentRoot(dep.agent.dirPath) ||
        hasSymlinkWithinRelativePath(dep.agent.dirPath, path.dirname(dep.linkPath))
      ) {
        continue;
      }
      await repointSymlink(dep.linkPath, newCanonicalReal);
    }

    return {
      ok: true,
      agentId,
      enabled: false,
      mode: 'removed',
      targetPath,
      canonicalPath: newCanonicalReal,
    };
  }

  if (hasOtherRealCopy) {
    await fsp.rm(targetPath, { recursive: targetLstat.isDirectory(), force: true });
    return {
      ok: true,
      agentId,
      enabled: false,
      mode: 'removed',
      targetPath,
    };
  }

  // Last remaining real copy: safely quarantine instead of deleting so no user data is lost!
  if (!disabledRoot) {
    return {
      ok: false,
      errorCode: 'INVALID_DISABLED_ROOT',
      error: 'Disabled quarantine root is required when disabling the last local copy',
    };
  }
  const quarantineRes = await setSkillEnabled({
    targets: targetLstat.isFile()
      ? {
          dirPath: path.dirname(targetPath),
          filePath: targetPath,
          fileName: path.basename(targetPath),
          scope: agentId,
          name: name || safeSlug,
        }
      : {
          dirPath: targetPath,
          scope: agentId,
          name: name || safeSlug,
        },
    enabled: false,
    disabledRoot,
    homedir,
  });

  if (!quarantineRes.ok) {
    return {
      ok: false,
      errorCode:
        quarantineRes.results?.[0]?.errorCode || quarantineRes.errorCode || 'DISABLE_FAILED',
      error:
        quarantineRes.results?.[0]?.error || quarantineRes.error || 'Failed to quarantine skill',
    };
  }

  return {
    ok: true,
    agentId,
    enabled: false,
    mode: 'quarantined',
    quarantined: true,
    targetPath,
  };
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
  setAgentInjection,
  setSkillEnabled,
  sha256Text,
  wrapManagedSkillContent,
};

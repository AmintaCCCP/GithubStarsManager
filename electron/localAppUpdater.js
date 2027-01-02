'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

const INSTALLER_EXTENSIONS = new Set(['.pkg', '.exe', '.msi', '.deb', '.rpm']);
const MACOS_ARCHIVE_EXTENSIONS = new Set(['.zip', '.dmg']);
// Installers and archives that must never be copied over a bound executable
// target as if they were a portable binary. Mirrors the renderer capability
// resolver (`NON_PORTABLE_BINARY_EXT_RE`) so direct IPC callers cannot turn an
// "open" action into a destructive replacement. `.exe` stays replaceable as a
// Windows portable binary.
const NON_PORTABLE_REPLACE_EXTENSIONS = new Set([
  '.pkg',
  '.msi',
  '.deb',
  '.rpm',
  '.zip',
  '.dmg',
  '.tar',
  '.tgz',
  '.gz',
  '.bz2',
  '.xz',
  '.7z',
  '.rar',
  '.iso',
  '.txt',
  '.text',
  '.md',
  '.markdown',
  '.rst',
  '.json',
  '.yml',
  '.yaml',
  '.xml',
  '.toml',
  '.csv',
  '.tsv',
  '.log',
  '.htm',
  '.html',
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.ico',
  '.bmp',
  '.sig',
  '.minisig',
  '.asc',
  '.pem',
  '.crt',
  '.cer',
  '.der',
  '.pub',
  '.sha1',
  '.sha256',
  '.sha512',
  '.sha1sum',
  '.sha256sum',
  '.sha512sum',
  '.md5',
  '.md5sum',
  '.b3',
  '.sum',
  '.sbom',
  '.spdx',
  '.plist',
  '.mod',
  '.info',
  '.lock',
  '.whl',
  '.gem',
  '.nupkg',
  '.vsix',
  '.crate',
  '.apk',
  '.ipa',
]);
const MAX_BACKUP_ENTRIES_PER_REPO = 5;

function sanitizeRepoDirName(repoFullName) {
  const raw = String(repoFullName || 'unknown').trim() || 'unknown';
  const safe =
    raw
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'unknown';
  const digest = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 8);
  return `${safe}-${digest}`;
}

const NON_PRERELEASE_SUFFIX_TOKENS = new Set([
  'stable',
  'release',
  'final',
  'ga',
  'x86',
  'x64',
  'x86_64',
  'i386',
  'i686',
  'ia32',
  'amd64',
  'arm64',
  'aarch64',
  'universal',
  'mac',
  'macos',
  'osx',
  'darwin',
  'win',
  'win32',
  'win64',
  'windows',
  'linux',
]);

function isNonPrereleaseSuffixToken(token) {
  if (NON_PRERELEASE_SUFFIX_TOKENS.has(token)) return true;
  if (token.includes('_')) {
    const subTokens = token.split('_').filter(Boolean);
    return subTokens.length > 0 && subTokens.every((sub) => NON_PRERELEASE_SUFFIX_TOKENS.has(sub));
  }
  return false;
}

function isPrereleaseSuffix(rawSuffix) {
  if (!rawSuffix) return false;
  const parts = rawSuffix.split('.').filter(Boolean);
  if (parts.length === 0) return false;
  const tokens = parts.flatMap((part) => part.toLowerCase().split('-').filter(Boolean));
  if (tokens.length > 0 && tokens.every((token) => isNonPrereleaseSuffixToken(token))) {
    return false;
  }
  return true;
}

function extractVersionFromOutput(text) {
  if (typeof text !== 'string') return null;
  const match = text.match(/(?:^|[^0-9A-Za-z])[vV]?(\d+(?:\.\d+){1,3}(?:-[0-9A-Za-z._-]+)?)/);
  if (match) return match[1];
  const calver = text.match(
    /(?:^|[^0-9A-Za-z])[vV]?(20\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?:-[0-9A-Za-z._-]+)?)(?:$|[^0-9A-Za-z])/,
  );
  return calver ? calver[1] : null;
}

function parseComparableVersionForScan(version) {
  if (typeof version !== 'string') return null;
  const trimmed = version.trim();
  if (!trimmed) return null;
  const semver = trimmed.match(/(?:^|[^0-9A-Za-z])[vV]?(\d+(?:\.\d+){1,3})(?:-([0-9A-Za-z._-]+))?/);
  if (semver) {
    const core = semver[1].split('.').map((part) => Number.parseInt(part, 10));
    if (core.every((n) => Number.isFinite(n))) {
      return { core, isPrerelease: isPrereleaseSuffix(semver[2]) };
    }
  }
  const calver = trimmed.match(
    /(?:^|[^0-9A-Za-z])[vV]?(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?:$|[^0-9])/,
  );
  if (calver) {
    const year = Number.parseInt(calver[1], 10);
    const month = Number.parseInt(calver[2], 10);
    const day = Number.parseInt(calver[3], 10);
    if (Number.isFinite(year) && Number.isFinite(month) && Number.isFinite(day)) {
      return { core: [year, month, day], isPrerelease: false };
    }
  }
  return null;
}

function normalizeComparablePrerelease(rawPrerelease) {
  if (!rawPrerelease) return [];
  const rawParts = rawPrerelease.split('.').filter(Boolean);
  if (rawParts.length === 0) return [];
  const normalizedTokens = rawParts.flatMap((part) =>
    part.toLowerCase().split('-').filter(Boolean),
  );
  if (
    normalizedTokens.length > 0 &&
    normalizedTokens.every((token) => isNonPrereleaseSuffixToken(token))
  ) {
    return [];
  }
  return rawParts.map((part) =>
    /^\d+$/.test(part) ? Number.parseInt(part, 10) : part.toLowerCase(),
  );
}

function parseComparableReleaseVersion(input) {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  const match = trimmed.match(
    /(?:^|[^0-9A-Za-z])[vV]?(\d+(?:\.\d+){1,3})(?:-([0-9A-Za-z._-]+))?(?:\+[0-9A-Za-z._-]+)?/,
  );
  if (match) {
    const core = match[1].split('.').map((segment) => Number.parseInt(segment, 10));
    if (core.some((part) => !Number.isFinite(part))) return null;
    return { core, prerelease: normalizeComparablePrerelease(match[2]) };
  }
  const calverMatch = trimmed.match(
    /(?:^|[^0-9A-Za-z])[vV]?(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?:$|[^0-9])/,
  );
  if (!calverMatch) return null;
  const year = Number.parseInt(calverMatch[1], 10);
  const month = Number.parseInt(calverMatch[2], 10);
  const day = Number.parseInt(calverMatch[3], 10);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null;
  return { core: [year, month, day], prerelease: [] };
}

function compareReleaseVersions(a, b) {
  const parsedA = parseComparableReleaseVersion(a);
  const parsedB = parseComparableReleaseVersion(b);
  if (!parsedA || !parsedB) return null;

  const maxLen = Math.max(parsedA.core.length, parsedB.core.length);
  for (let i = 0; i < maxLen; i += 1) {
    const left = parsedA.core[i] ?? 0;
    const right = parsedB.core[i] ?? 0;
    if (left !== right) return left > right ? 1 : -1;
  }

  const aPre = parsedA.prerelease;
  const bPre = parsedB.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const maxPre = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < maxPre; i += 1) {
    const left = aPre[i];
    const right = bPre[i];
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    if (left === right) continue;
    if (typeof left === 'number' && typeof right === 'number') {
      return left > right ? 1 : -1;
    }
    if (typeof left === 'number') return -1;
    if (typeof right === 'number') return 1;
    return left < right ? -1 : 1;
  }
  return 0;
}

function checkDowngradeBlock(targetVersion, installedVersion) {
  const target = typeof targetVersion === 'string' ? targetVersion.trim() : '';
  const installed = typeof installedVersion === 'string' ? installedVersion.trim() : '';
  if (!target || !installed) return null;
  const compared = compareReleaseVersions(target, installed);
  if (compared !== null && compared < 0) {
    return {
      ok: false,
      errorCode: 'DOWNGRADE_BLOCKED',
      installedVersion: installed,
      targetVersion: target,
      error: `Downgrade blocked: installed version (${installed}) is newer than target version (${target})`,
    };
  }
  return null;
}

function compareScannedVersions(a, b) {
  const parsedA = parseComparableVersionForScan(a);
  const parsedB = parseComparableVersionForScan(b);
  if (!parsedA && !parsedB) return 0;
  if (parsedA && !parsedB) return 1;
  if (!parsedA && parsedB) return -1;
  const maxLen = Math.max(parsedA.core.length, parsedB.core.length);
  for (let i = 0; i < maxLen; i += 1) {
    const left = parsedA.core[i] ?? 0;
    const right = parsedB.core[i] ?? 0;
    if (left !== right) return left > right ? 1 : -1;
  }
  if (parsedA.isPrerelease !== parsedB.isPrerelease) {
    return parsedA.isPrerelease ? -1 : 1;
  }
  return 0;
}

/**
 * Lightweight XML plist string key extractor for macOS Info.plist files
 * (falls back to plutil on binary plists when running on darwin).
 */
function parseXmlPlistFields(xml) {
  const readKey = (key) => {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`<key>${escaped}</key>\\s*<string>([^<]*)</string>`, 'i');
    const match = xml.match(regex);
    return match ? match[1].trim() : '';
  };
  return {
    bundleId: readKey('CFBundleIdentifier'),
    shortVersion: readKey('CFBundleShortVersionString'),
    bundleVersion: readKey('CFBundleVersion'),
    displayName: readKey('CFBundleDisplayName') || readKey('CFBundleName'),
    executable: readKey('CFBundleExecutable'),
  };
}

async function readMacOsAppInfo(appPath, options = {}) {
  const execFn = options.execFileAsync || execFileAsync;
  const plistPath = path.join(appPath, 'Contents', 'Info.plist');
  let raw;
  try {
    raw = await fsp.readFile(plistPath);
  } catch {
    return null;
  }

  let xmlText;
  const isBinaryPlist = raw.length >= 6 && raw.subarray(0, 6).toString('ascii') === 'bplist';
  if (isBinaryPlist && (options.platform || process.platform) === 'darwin') {
    try {
      const { stdout } = await execFn('plutil', ['-convert', 'xml1', '-o', '-', plistPath], {
        timeout: 4000,
      });
      xmlText = stdout;
    } catch {
      return null;
    }
  } else {
    xmlText = raw.toString('utf8');
  }

  const parsed = parseXmlPlistFields(xmlText);
  const version = parsed.shortVersion || parsed.bundleVersion || '';
  const fallbackName = path.basename(appPath, '.app');
  let teamId = '';
  if ((options.platform || process.platform) === 'darwin' && !options.skipCodesign) {
    try {
      await execFn('codesign', ['--verify', '--deep', '--strict', appPath], {
        timeout: 8000,
      });
      const { stderr } = await execFn('codesign', ['-dv', '--verbose=2', appPath], {
        timeout: 4000,
      });
      const teamMatch = String(stderr || '').match(/TeamIdentifier=([A-Za-z0-9]+)/);
      if (teamMatch && teamMatch[1] !== 'not') {
        teamId = teamMatch[1];
      }
    } catch {
      // Unsigned or ad-hoc signed app; leave teamId empty.
    }
  }

  return {
    type: 'macos_app',
    display_name: parsed.displayName || fallbackName,
    bundle_id: parsed.bundleId || undefined,
    version: version || undefined,
    install_path: appPath,
    team_id: teamId || undefined,
    executable: parsed.executable || undefined,
  };
}

async function scanMacOsApps(options = {}) {
  const homedir = typeof options.homedir === 'function' ? options.homedir() : os.homedir();
  const roots = Array.isArray(options.appDirs)
    ? options.appDirs
    : ['/Applications', path.join(homedir, 'Applications')];

  const results = [];
  const seen = new Set();

  for (const dir of roots) {
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.name.endsWith('.app')) continue;
      const fullPath = path.join(dir, entry.name);
      if (seen.has(fullPath)) continue;
      seen.add(fullPath);
      const info = await readMacOsAppInfo(fullPath, { ...options, skipCodesign: true });
      if (info) {
        results.push(info);
      }
    }
  }

  results.sort((a, b) => a.display_name.localeCompare(b.display_name));
  return results;
}

async function scanWindowsRegistryApps(options = {}) {
  const execFn = options.execFileAsync || execFileAsync;
  const regKeys = [
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  ];

  const byDisplayName = new Map();

  for (const rootKey of regKeys) {
    let stdout;
    try {
      const res = await execFn('reg', ['query', rootKey, '/s'], {
        timeout: 8000,
        maxBuffer: 4 * 1024 * 1024,
      });
      stdout = String(res.stdout || '');
    } catch {
      continue;
    }

    const blocks = stdout.split(/\r?\n\r?\n/);
    for (const block of blocks) {
      const lines = block.split(/\r?\n/).map((line) => line.trim());
      if (lines.length < 2) continue;
      const keyLine = lines[0];
      if (!keyLine.startsWith('HKEY_')) continue;

      let displayName = '';
      let displayVersion = '';
      let installLocation = '';
      for (let i = 1; i < lines.length; i += 1) {
        const match = lines[i].match(/^(\S+)\s+REG_\w+\s+(.+)$/);
        if (!match) continue;
        const [, field, value] = match;
        if (field === 'DisplayName') displayName = value.trim();
        else if (field === 'DisplayVersion') displayVersion = value.trim();
        else if (field === 'InstallLocation') installLocation = value.trim();
      }

      if (!displayName) continue;
      const candidate = {
        type: 'windows_registry',
        display_name: displayName,
        version: displayVersion || undefined,
        registry_key: keyLine,
        install_path: installLocation || undefined,
      };

      const dedupeKey = displayName.toLowerCase();
      const existing = byDisplayName.get(dedupeKey);
      if (!existing) {
        byDisplayName.set(dedupeKey, candidate);
        continue;
      }

      const cmp = compareScannedVersions(candidate.version, existing.version);
      if (
        cmp > 0 ||
        (cmp === 0 && !existing.version && candidate.version) ||
        (cmp === 0 && !existing.install_path && candidate.install_path)
      ) {
        byDisplayName.set(dedupeKey, candidate);
      }
    }
  }

  const results = Array.from(byDisplayName.values());
  results.sort((a, b) => a.display_name.localeCompare(b.display_name));
  return results;
}

async function scanInstalledApps(options = {}) {
  const platform = options.platform || process.platform;
  if (platform === 'darwin') {
    return scanMacOsApps(options);
  }
  if (platform === 'win32') {
    return scanWindowsRegistryApps(options);
  }
  return [];
}

async function probeLocalTargetVersion(target, options = {}) {
  if (!target || typeof target !== 'object') {
    return { ok: false, error: 'INVALID_TARGET' };
  }
  const execFn = options.execFileAsync || execFileAsync;
  const platform = options.platform || process.platform;

  if (target.type === 'macos_app' && target.install_path) {
    const info = await readMacOsAppInfo(target.install_path, options);
    if (!info) return { ok: false, error: 'APP_NOT_FOUND' };
    return {
      ok: true,
      version: info.version || '',
      bundleId: info.bundle_id,
      teamId: info.team_id,
      displayName: info.display_name,
    };
  }

  if (target.type === 'windows_registry' && target.registry_key && platform === 'win32') {
    try {
      const { stdout } = await execFn(
        'reg',
        ['query', target.registry_key, '/v', 'DisplayVersion'],
        {
          timeout: 4000,
        },
      );
      const match = String(stdout || '').match(/DisplayVersion\s+REG_\w+\s+(.+)/);
      return { ok: true, version: match ? match[1].trim() : '' };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  if (target.type === 'executable' && target.install_path) {
    const args =
      Array.isArray(target.version_args) && target.version_args.length > 0
        ? target.version_args
        : ['--version'];
    try {
      const { stdout, stderr } = await execFn(target.install_path, args, {
        timeout: 5000,
        maxBuffer: 512 * 1024,
      });
      const combined = `${stdout || ''}\n${stderr || ''}`.trim();
      const version = extractVersionFromOutput(combined);
      if (!version) {
        return { ok: false, error: 'VERSION_NOT_PARSED', rawOutput: combined.slice(0, 400) };
      }
      return { ok: true, version, rawOutput: combined.slice(0, 400) };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  return { ok: false, error: 'UNSUPPORTED_TARGET_TYPE' };
}

async function copyRecursive(src, dest) {
  await fsp.cp(src, dest, { recursive: true, preserveTimestamps: true, force: true });
}

async function pruneOldBackups(repoBackupDir) {
  try {
    const entries = await fsp.readdir(repoBackupDir, { withFileTypes: true });
    const dirs = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
      .reverse();
    for (const oldDir of dirs.slice(MAX_BACKUP_ENTRIES_PER_REPO)) {
      await fsp.rm(path.join(repoBackupDir, oldDir), { recursive: true, force: true });
    }
  } catch {
    // Ignore prune errors
  }
}

async function listBackups({ backupRoot, repoFullName }) {
  if (!backupRoot || !repoFullName) return [];
  const repoBackupDir = path.join(backupRoot, sanitizeRepoDirName(repoFullName));
  let entries;
  try {
    entries = await fsp.readdir(repoBackupDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const items = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const metaPath = path.join(repoBackupDir, entry.name, 'backup-meta.json');
    try {
      const meta = JSON.parse(await fsp.readFile(metaPath, 'utf8'));
      if (meta.repoFullName !== repoFullName) continue;
      items.push({
        id: entry.name,
        ...meta,
      });
    } catch {
      // Skip incomplete backup folders
    }
  }
  items.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  return items;
}

async function listAllBackups({ backupRoot }) {
  if (!backupRoot) return {};
  let repoDirs;
  try {
    repoDirs = await fsp.readdir(backupRoot, { withFileTypes: true });
  } catch {
    return {};
  }
  // Null-prototype map: a crafted meta whose repoFullName happens to be a
  // built-in property name ("constructor", "__proto__", …) must not break the
  // whole listing for every other repository.
  const grouped = Object.create(null);
  for (const repoDir of repoDirs) {
    if (!repoDir.isDirectory()) continue;
    const repoPath = path.join(backupRoot, repoDir.name);
    let snapshots;
    try {
      snapshots = await fsp.readdir(repoPath, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of snapshots) {
      if (!entry.isDirectory()) continue;
      const metaPath = path.join(repoPath, entry.name, 'backup-meta.json');
      try {
        const meta = JSON.parse(await fsp.readFile(metaPath, 'utf8'));
        const repoFullName = typeof meta.repoFullName === 'string' ? meta.repoFullName.trim() : '';
        if (!repoFullName || !repoFullName.includes('/')) continue;
        const expectedDir = sanitizeRepoDirName(repoFullName);
        if (repoDir.name !== expectedDir) continue;
        const repoKey = repoFullName.toLowerCase();
        if (!grouped[repoKey]) grouped[repoKey] = [];
        grouped[repoKey].push({
          id: entry.name,
          ...meta,
        });
      } catch {
        // Skip incomplete or invalid backup folders
      }
    }
  }
  for (const key of Object.keys(grouped)) {
    grouped[key].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  }
  return grouped;
}

async function createTargetBackup({ backupRoot, repoFullName, targetPath, previousVersion }) {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const repoBackupDir = path.join(backupRoot, sanitizeRepoDirName(repoFullName));
  const snapshotDir = path.join(repoBackupDir, timestamp);
  const targetName = path.basename(targetPath);
  const payloadPath = path.join(snapshotDir, targetName);

  await fsp.mkdir(snapshotDir, { recursive: true });
  await copyRecursive(targetPath, payloadPath);
  const meta = {
    repoFullName,
    targetPath,
    targetName,
    payloadPath,
    targetType: String(targetPath || '')
      .toLowerCase()
      .endsWith('.app')
      ? 'macos_app'
      : 'file',
    previousVersion: previousVersion || '',
    createdAt: new Date().toISOString(),
  };
  await fsp.writeFile(
    path.join(snapshotDir, 'backup-meta.json'),
    `${JSON.stringify(meta, null, 2)}\n`,
    'utf8',
  );
  await pruneOldBackups(repoBackupDir);
  return { id: timestamp, ...meta };
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function isMacAppRunning(appPath, execFn = execFileAsync, appInfo = null) {
  const appName = path.basename(appPath, '.app');
  try {
    const { stdout } = await execFn('pgrep', ['-f', `${escapeRegex(appPath)}/Contents/MacOS/`], {
      timeout: 2000,
    });
    if (String(stdout || '').trim()) return true;
  } catch {
    // Fall back to the bundle executable name below.
  }

  let executable = appInfo?.executable;
  if (!executable) {
    const info = await readMacOsAppInfo(appPath, {
      platform: 'darwin',
      execFileAsync: execFn,
      skipCodesign: true,
    }).catch(() => null);
    executable = info?.executable;
  }
  const processName = String(executable || appName || '').trim();
  if (!processName) return false;

  try {
    const { stdout } = await execFn('pgrep', ['-x', escapeRegex(processName)], {
      timeout: 2000,
    });
    return Boolean(String(stdout || '').trim());
  } catch {
    return false;
  }
}

async function waitForMacAppExit(
  appPath,
  execFn,
  { appInfo = null, intervalMs = 500, timeoutMs = 10000 } = {},
) {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  const pollInterval = Math.max(1, intervalMs);
  while (await isMacAppRunning(appPath, execFn, appInfo)) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;
    await new Promise((resolve) => setTimeout(resolve, Math.min(pollInterval, remaining)));
  }
  return true;
}

function isMacAppTarget(targetPath, meta = {}) {
  const type = String(meta.targetType || meta.type || '').toLowerCase();
  return (
    type === 'macos_app' ||
    type.endsWith('.app') ||
    String(targetPath || '')
      .toLowerCase()
      .endsWith('.app')
  );
}

async function findFirstAppBundle(dirPath) {
  const entries = await fsp.readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory() && entry.name.endsWith('.app')) {
      return path.join(dirPath, entry.name);
    }
  }
  for (const entry of entries) {
    if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== '__MACOSX') {
      const nested = await findFirstAppBundle(path.join(dirPath, entry.name));
      if (nested) return nested;
    }
  }
  return null;
}

/**
 * Apply a verified downloaded release asset to a local target.
 * Strictly refuses execution when `task.checksumStatus === 'mismatch'`.
 */
async function applyDownloadedUpdate(options) {
  return withRepoOperationLock(options?.task?.repoFullName, () =>
    applyDownloadedUpdateUnlocked(options),
  );
}

async function applyDownloadedUpdateUnlocked({
  task,
  rule,
  backupRoot,
  forceSignatureOverride = false,
  quitRunningApp = false,
  quitPollIntervalMs = 500,
  quitPollTimeoutMs = 10000,
  openPathFn,
  execFn = execFileAsync,
  platform = process.platform,
}) {
  if (!task || !task.finalPath) {
    return { ok: false, errorCode: 'NO_DOWNLOAD_FILE', error: 'Downloaded file path is missing' };
  }

  // Hard guardrail: never install or replace when SHA-256 checksum mismatched.
  if (task.checksumStatus === 'mismatch') {
    return {
      ok: false,
      errorCode: 'CHECKSUM_MISMATCH',
      error: 'SHA-256 checksum mismatch; installation blocked for safety',
    };
  }

  if (!fs.existsSync(task.finalPath)) {
    return { ok: false, errorCode: 'FILE_NOT_FOUND', error: 'Downloaded file no longer exists' };
  }

  const ext = path.extname(task.finalPath).toLowerCase();
  const target = rule?.local_target;

  // 1. Standard OS installers (.pkg / .exe / .msi / .deb / .rpm)
  if (INSTALLER_EXTENSIONS.has(ext) && (!target || target.type !== 'executable')) {
    if (typeof openPathFn === 'function') {
      const errMsg = await openPathFn(task.finalPath);
      if (errMsg) {
        return { ok: false, errorCode: 'INSTALLER_LAUNCH_FAILED', error: errMsg };
      }
      return {
        ok: true,
        mode: 'installer_launched',
        launchedPath: task.finalPath,
      };
    }
    return {
      ok: false,
      errorCode: 'INSTALLER_UNAVAILABLE',
      error: 'Installer launcher unavailable',
    };
  }

  // 2. macOS .app direct replacement from .zip or .dmg
  if (
    platform === 'darwin' &&
    target?.type === 'macos_app' &&
    target.install_path &&
    MACOS_ARCHIVE_EXTENSIONS.has(ext)
  ) {
    const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'gsm-app-update-'));
    let mountedVolume = null;
    try {
      let extractedAppPath = null;
      if (ext === '.zip') {
        await execFn('ditto', ['-xk', task.finalPath, tempDir], { timeout: 60000 });
        extractedAppPath = await findFirstAppBundle(tempDir);
      } else if (ext === '.dmg') {
        const mountPoint = path.join(tempDir, 'mount');
        await fsp.mkdir(mountPoint, { recursive: true });
        await execFn(
          'hdiutil',
          ['attach', task.finalPath, '-nobrowse', '-readonly', '-mountpoint', mountPoint],
          { timeout: 60000 },
        );
        mountedVolume = mountPoint;
        extractedAppPath = await findFirstAppBundle(mountPoint);
      }

      if (!extractedAppPath) {
        return {
          ok: false,
          errorCode: 'NO_APP_IN_ARCHIVE',
          error: 'No .app bundle found inside downloaded archive',
        };
      }

      const [currentInfo, nextInfo] = await Promise.all([
        readMacOsAppInfo(target.install_path, { platform, execFileAsync: execFn }),
        readMacOsAppInfo(extractedAppPath, { platform, execFileAsync: execFn }),
      ]);

      if (!nextInfo) {
        return {
          ok: false,
          errorCode: 'INVALID_APP',
          error: 'Downloaded archive does not contain a valid macOS .app bundle',
        };
      }

      // Reject mismatched Bundle ID unconditionally
      const expectedBundleId = target.bundle_id || currentInfo?.bundle_id;
      if (expectedBundleId) {
        const actualBundleId = String(nextInfo.bundle_id || '').trim();
        if (!actualBundleId || expectedBundleId !== actualBundleId) {
          return {
            ok: false,
            errorCode: 'BUNDLE_ID_MISMATCH',
            error: `Bundle ID mismatch: expected ${expectedBundleId}, got ${actualBundleId || 'missing'}`,
            expectedBundleId,
            actualBundleId: actualBundleId || undefined,
          };
        }
      }

      // Hard guardrail: refuse to overwrite a newer installed .app with an older version
      const installedVersionForCheck = currentInfo?.version || rule?.installed_version || '';
      const targetVersionForCheck = nextInfo?.version || task.tagName || '';
      const downgradeBlock = checkDowngradeBlock(targetVersionForCheck, installedVersionForCheck);
      if (downgradeBlock) {
        return downgradeBlock;
      }

      // Require explicit confirmation when Team ID changes or signature is missing
      const expectedTeamId = target.team_id || currentInfo?.team_id || '';
      const nextTeamId = nextInfo.team_id || '';
      const signatureChanged = Boolean(expectedTeamId && expectedTeamId !== nextTeamId);
      const signatureMissing = !nextTeamId;
      if ((signatureChanged || signatureMissing) && !forceSignatureOverride) {
        return {
          ok: false,
          errorCode: 'SIGNATURE_CONFIRMATION_REQUIRED',
          requiresSignatureConfirmation: true,
          expectedTeamId,
          actualTeamId: nextTeamId,
          error: signatureChanged
            ? `Developer Team ID changed (${expectedTeamId} -> ${nextTeamId || 'unsigned'})`
            : 'Downloaded .app has no verified developer Team ID',
        };
      }

      // Check if target app is currently running
      const running = await isMacAppRunning(target.install_path, execFn, currentInfo);
      if (running && !quitRunningApp) {
        return {
          ok: false,
          errorCode: 'APP_RUNNING',
          appRunning: true,
          error: `${currentInfo?.display_name || path.basename(target.install_path)} is currently running`,
        };
      }

      if (running) {
        const quitArgs = buildMacQuitAppArgs(target.install_path);
        if (!quitArgs) {
          return {
            ok: false,
            errorCode: 'APP_RUNNING',
            appRunning: true,
            error: `${currentInfo?.display_name || path.basename(target.install_path)} is currently running`,
          };
        }
        try {
          await execFn('osascript', quitArgs, {
            timeout: 5000,
          });
        } catch {
          // Best-effort graceful quit
        }
        const exited = await waitForMacAppExit(target.install_path, execFn, {
          appInfo: currentInfo,
          intervalMs: quitPollIntervalMs,
          timeoutMs: quitPollTimeoutMs,
        });
        if (!exited) {
          return {
            ok: false,
            errorCode: 'APP_RUNNING',
            appRunning: true,
            error: `${currentInfo?.display_name || path.basename(target.install_path)} did not quit`,
          };
        }
      }

      const backup = fs.existsSync(target.install_path)
        ? await createTargetBackup({
            backupRoot,
            repoFullName: task.repoFullName,
            targetPath: target.install_path,
            previousVersion: currentInfo?.version || rule?.installed_version || '',
          })
        : null;

      const stagingPath = `${target.install_path}.gsm-staging-${Date.now()}`;
      try {
        await copyRecursive(extractedAppPath, stagingPath);
        await fsp.rm(target.install_path, { recursive: true, force: true });
        await fsp.rename(stagingPath, target.install_path);
      } catch (swapErr) {
        await fsp.rm(stagingPath, { recursive: true, force: true }).catch(() => {});
        if (backup && fs.existsSync(backup.payloadPath)) {
          await copyRecursive(backup.payloadPath, target.install_path).catch(() => {});
        }
        throw swapErr;
      }

      return {
        ok: true,
        mode: 'macos_app_replaced',
        installedVersion: nextInfo?.version || task.tagName || '',
        backupId: backup?.id,
        targetPath: target.install_path,
      };
    } finally {
      if (mountedVolume) {
        await execFn('hdiutil', ['detach', mountedVolume, '-quiet'], { timeout: 15000 }).catch(
          () => {},
        );
      }
      await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  // 3. Portable executable / single-file replacement
  if (
    target?.type === 'executable' &&
    target.install_path &&
    !NON_PORTABLE_REPLACE_EXTENSIONS.has(ext)
  ) {
    // Hard guardrail: refuse to overwrite a newer installed binary with an older version
    const downgradeBlock = checkDowngradeBlock(task.tagName || '', rule?.installed_version || '');
    if (downgradeBlock) {
      return downgradeBlock;
    }

    const backup = fs.existsSync(target.install_path)
      ? await createTargetBackup({
          backupRoot,
          repoFullName: task.repoFullName,
          targetPath: target.install_path,
          previousVersion: rule?.installed_version || '',
        })
      : null;

    const stagingPath = `${target.install_path}.gsm-staging-${Date.now()}`;
    try {
      await fsp.mkdir(path.dirname(target.install_path), { recursive: true });
      await fsp.copyFile(task.finalPath, stagingPath);
      if (platform !== 'win32') {
        await fsp.chmod(stagingPath, 0o755).catch(() => {});
      }
      await fsp.rename(stagingPath, target.install_path);
    } catch (err) {
      await fsp.rm(stagingPath, { force: true }).catch(() => {});
      if (backup && fs.existsSync(backup.payloadPath)) {
        await fsp.copyFile(backup.payloadPath, target.install_path).catch(() => {});
      }
      return {
        ok: false,
        errorCode: 'PORTABLE_REPLACE_FAILED',
        error: err instanceof Error ? err.message : String(err),
      };
    }

    return {
      ok: true,
      mode: 'portable_replaced',
      installedVersion: task.tagName || '',
      backupId: backup?.id,
      targetPath: target.install_path,
    };
  }

  // Fallback: open downloaded file with system handler
  if (typeof openPathFn === 'function') {
    const errMsg = await openPathFn(task.finalPath);
    if (errMsg) {
      return { ok: false, errorCode: 'OPEN_FAILED', error: errMsg };
    }
    return {
      ok: true,
      mode: 'file_opened',
      launchedPath: task.finalPath,
    };
  }

  return {
    ok: false,
    errorCode: 'NO_LOCAL_TARGET',
    error: 'No local installation target configured',
  };
}

// Serialises apply / rollback per repository so two overlapping requests can
// never interleave their staging → remove → rename sequence on the same target.
const inFlightRepoOperations = new Set();

function repoOperationKey(repoFullName) {
  const raw = typeof repoFullName === 'string' ? repoFullName.trim().toLowerCase() : '';
  return raw || null;
}

async function withRepoOperationLock(repoFullName, operation) {
  const key = repoOperationKey(repoFullName);
  if (!key) return operation();
  if (inFlightRepoOperations.has(key)) {
    return {
      ok: false,
      errorCode: 'OPERATION_IN_PROGRESS',
      error: 'Another local app update or rollback is already in progress for this repository',
    };
  }
  inFlightRepoOperations.add(key);
  try {
    return await operation();
  } finally {
    inFlightRepoOperations.delete(key);
  }
}

async function rollbackLastUpdate({
  backupRoot,
  repoFullName,
  backupId,
  quitRunningApp = false,
  quitPollIntervalMs = 500,
  quitPollTimeoutMs = 10000,
  execFn = execFileAsync,
  platform = process.platform,
}) {
  return withRepoOperationLock(repoFullName, () =>
    rollbackLastUpdateUnlocked({
      backupRoot,
      repoFullName,
      backupId,
      quitRunningApp,
      quitPollIntervalMs,
      quitPollTimeoutMs,
      execFn,
      platform,
    }),
  );
}

async function rollbackLastUpdateUnlocked({
  backupRoot,
  repoFullName,
  backupId,
  quitRunningApp = false,
  quitPollIntervalMs = 500,
  quitPollTimeoutMs = 10000,
  execFn = execFileAsync,
  platform = process.platform,
}) {
  const backups = await listBackups({ backupRoot, repoFullName });
  const chosen = backupId ? backups.find((item) => item.id === backupId) : backups[0];
  if (!chosen || !chosen.payloadPath || !chosen.targetPath) {
    return { ok: false, errorCode: 'NO_BACKUP_FOUND', error: 'No rollback backup found' };
  }
  if (chosen.repoFullName !== repoFullName) {
    return {
      ok: false,
      errorCode: 'BACKUP_REPO_MISMATCH',
      error: 'Rollback backup does not belong to the requested repository',
    };
  }
  // Verify the restore payload before asking the user's app to quit: a missing
  // snapshot must never cost the user a running application.
  if (!fs.existsSync(chosen.payloadPath)) {
    return { ok: false, errorCode: 'BACKUP_MISSING', error: 'Backup payload is missing on disk' };
  }
  if (platform === 'darwin' && isMacAppTarget(chosen.targetPath, chosen)) {
    const currentInfo = await readMacOsAppInfo(chosen.targetPath, {
      platform,
      execFileAsync: execFn,
      skipCodesign: true,
    }).catch(() => null);
    const running = await isMacAppRunning(chosen.targetPath, execFn, currentInfo);
    if (running && !quitRunningApp) {
      return {
        ok: false,
        errorCode: 'APP_RUNNING',
        appRunning: true,
        error: `${currentInfo?.display_name || path.basename(chosen.targetPath)} is currently running`,
      };
    }
    if (running) {
      const quitArgs = buildMacQuitAppArgs(chosen.targetPath);
      if (!quitArgs) {
        return {
          ok: false,
          errorCode: 'APP_RUNNING',
          appRunning: true,
          error: `${currentInfo?.display_name || path.basename(chosen.targetPath)} is currently running`,
        };
      }
      try {
        await execFn('osascript', quitArgs, { timeout: 5000 });
      } catch {
        // Best-effort graceful quit
      }
      const exited = await waitForMacAppExit(chosen.targetPath, execFn, {
        appInfo: currentInfo,
        intervalMs: quitPollIntervalMs,
        timeoutMs: quitPollTimeoutMs,
      });
      if (!exited) {
        return {
          ok: false,
          errorCode: 'APP_RUNNING',
          appRunning: true,
          error: `${currentInfo?.display_name || path.basename(chosen.targetPath)} did not quit`,
        };
      }
    }
  }

  const stagingPath = `${chosen.targetPath}.gsm-rollback-${Date.now()}`;
  const previousPath = `${chosen.targetPath}.gsm-rollback-previous-${Date.now()}`;
  let targetMovedAside = false;
  try {
    await copyRecursive(chosen.payloadPath, stagingPath);
    // Move the current app aside instead of deleting it first, so a failed
    // swap can restore the exact previous installation.
    if (fs.existsSync(chosen.targetPath)) {
      await fsp.rename(chosen.targetPath, previousPath);
      targetMovedAside = true;
    }
    try {
      await fsp.rename(stagingPath, chosen.targetPath);
    } catch (swapErr) {
      if (targetMovedAside) {
        await fsp.rename(previousPath, chosen.targetPath).then(
          () => {
            targetMovedAside = false;
          },
          () => {},
        );
      }
      throw swapErr;
    }
    if (targetMovedAside) {
      await fsp.rm(previousPath, { recursive: true, force: true }).catch(() => {});
    }
    return {
      ok: true,
      restoredVersion: chosen.previousVersion || '',
      targetPath: chosen.targetPath,
      backupId: chosen.id,
    };
  } catch (err) {
    if (targetMovedAside) {
      // Best effort: never abandon the moved-aside installation if the restore
      // failed for a transient reason.
      await fsp.rename(previousPath, chosen.targetPath).catch(() => {});
    }
    await fsp.rm(stagingPath, { recursive: true, force: true }).catch(() => {});
    return {
      ok: false,
      errorCode: 'ROLLBACK_FAILED',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Execute an optional post-download update command hook (brew / winget / scoop / custom).
 * Strictly blocked when `task.checksumStatus === 'mismatch'`.
 */
async function runPostDownloadHook({ task, hook, timeoutMs = 120000 }) {
  if (task?.checksumStatus === 'mismatch') {
    return {
      ok: false,
      exitCode: -1,
      errorCode: 'CHECKSUM_MISMATCH',
      stdout: '',
      stderr: 'SHA-256 checksum mismatch; post-download hook blocked for safety',
    };
  }

  if (!hook || !hook.enabled || typeof hook.command !== 'string' || !hook.command.trim()) {
    return {
      ok: false,
      exitCode: -1,
      errorCode: 'HOOK_DISABLED',
      stdout: '',
      stderr: 'Post-download hook is not enabled or command is empty',
    };
  }

  const env = {
    ...process.env,
    GSM_ASSET_PATH: task?.finalPath || '',
    GSM_ASSET_NAME: task?.assetName || '',
    GSM_RELEASE_TAG: task?.tagName || '',
    GSM_REPO_FULL_NAME: task?.repoFullName || '',
  };

  return new Promise((resolve) => {
    const child = spawn(hook.command.trim(), {
      shell: true,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGTERM');
      resolve({
        ok: false,
        exitCode: -1,
        errorCode: 'HOOK_TIMEOUT',
        stdout: stdout.slice(-8000),
        stderr: `${stderr}\nCommand timed out after ${timeoutMs}ms`.trim().slice(-8000),
      });
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      if (stdout.length > 32000) stdout = stdout.slice(-16000);
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
      if (stderr.length > 32000) stderr = stderr.slice(-16000);
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ok: false,
        exitCode: -1,
        errorCode: 'HOOK_SPAWN_ERROR',
        stdout: stdout.slice(-8000),
        stderr: err instanceof Error ? err.message : String(err),
      });
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const exitCode = typeof code === 'number' ? code : -1;
      resolve({
        ok: exitCode === 0,
        exitCode,
        stdout: stdout.slice(-8000),
        stderr: stderr.slice(-8000),
      });
    });
  });
}

/**
 * Path-exact graceful quit for macOS app bundles.
 *
 * The script only enumerates already-running applications and asks the one whose
 * bundle URL equals the supplied path to quit normally (`NSRunningApplication
 * -terminate`, the same request as the Quit menu: documents may still prompt to
 * save). It never resolves an app by name or bundle identifier, so a different
 * copy of the same app, an unrelated app with a coincidentally equal name, or a
 * backup snapshot can never be targeted, and nothing can be launched as a side
 * effect. The path travels as `argv`, never interpolated into the script text.
 */
const MAC_QUIT_APP_SCRIPT = `function run(argv) {
  ObjC.import('AppKit');
  var target = argv[0];
  var apps = $.NSWorkspace.sharedWorkspace.runningApplications;
  var terminated = 0;
  for (var i = 0; i < apps.count; i++) {
    var app = apps.objectAtIndex(i);
    var bundleUrl = app.bundleURL;
    if (bundleUrl && ObjC.unwrap(bundleUrl.path) === target) {
      app.terminate;
      terminated += 1;
    }
  }
  return String(terminated);
}`;

function buildMacQuitAppArgs(appPath) {
  if (typeof appPath !== 'string' || !appPath.trim()) return null;
  return ['-l', 'JavaScript', '-e', MAC_QUIT_APP_SCRIPT, '--', path.resolve(appPath)];
}

module.exports = {
  applyDownloadedUpdate,
  buildMacQuitAppArgs,
  compareReleaseVersions,
  extractVersionFromOutput,
  isMacAppRunning,
  listAllBackups,
  listBackups,
  parseXmlPlistFields,
  probeLocalTargetVersion,
  readMacOsAppInfo,
  rollbackLastUpdate,
  runPostDownloadHook,
  sanitizeRepoDirName,
  scanInstalledApps,
};

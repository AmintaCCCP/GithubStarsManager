'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');

const LOCAL_WORKSPACE_PLUGIN_ID = 'builtin.local-workspace';
const CONFIG_STORAGE_KEY = 'workspaceConfig';
const DEFAULT_MAX_SCAN_DEPTH = 3;
const MAX_SCANNED_REPOS = 1000;
const DEFAULT_GIT_CONCURRENCY = 4;
const MAX_GIT_CONCURRENCY = 8;
const GIT_STATUS_TIMEOUT_MS = 8000;
const GIT_NETWORK_TIMEOUT_MS = 30000;

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.cache',
  '.Trash',
  '.venv',
  'venv',
  'dist',
  'build',
  'target',
  '__pycache__',
  '.next',
  '.nuxt',
  '.idea',
  '.vscode',
]);

const DEFAULT_CONFIG = Object.freeze({
  roots: [],
  preferredEditor: 'vscode',
  preferredTerminal: 'default',
  defaultCloneDir: '',
});

const EDITOR_DEFINITIONS = [
  {
    id: 'vscode',
    label: 'VS Code',
    commands: ['code'],
    macApp: '/Applications/Visual Studio Code.app',
  },
  { id: 'cursor', label: 'Cursor', commands: ['cursor'], macApp: '/Applications/Cursor.app' },
  {
    id: 'windsurf',
    label: 'Windsurf',
    commands: ['windsurf'],
    macApp: '/Applications/Windsurf.app',
  },
  { id: 'zed', label: 'Zed', commands: ['zed'], macApp: '/Applications/Zed.app' },
  {
    id: 'webstorm',
    label: 'WebStorm',
    commands: ['webstorm'],
    macApp: '/Applications/WebStorm.app',
  },
  {
    id: 'idea',
    label: 'IntelliJ IDEA',
    commands: ['idea'],
    macApp: '/Applications/IntelliJ IDEA.app',
  },
];

function parseGitRemoteFullName(remoteUrl) {
  if (typeof remoteUrl !== 'string') return null;
  const trimmed = remoteUrl.trim();
  if (!trimmed) return null;

  // SCP-like SSH syntax: git@github.com:owner/repo.git or user@host:owner/repo
  const scpMatch = trimmed.match(/^[^@\s/]+@[^:\s/]+:([^/\s]+)\/([^/\s#?]+?)(?:\.git)?\/?$/);
  if (scpMatch) {
    return `${scpMatch[1]}/${scpMatch[2]}`.toLowerCase();
  }

  // Standard URL syntax: https://..., http://..., ssh://..., git://...
  try {
    const parsed = new URL(trimmed);
    const segments = parsed.pathname
      .replace(/^\/+|\/+$/g, '')
      .split('/')
      .filter(Boolean);
    if (segments.length >= 2) {
      const owner = segments[segments.length - 2];
      const repo = segments[segments.length - 1].replace(/\.git$/i, '');
      if (owner && repo) {
        return `${owner}/${repo}`.toLowerCase();
      }
    }
  } catch {
    return null;
  }

  return null;
}

function parseGitConfigOrigin(configText) {
  if (typeof configText !== 'string' || !configText) return null;
  const lines = configText.split(/\r?\n/);
  let inOriginSection = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    if (line.startsWith('[')) {
      inOriginSection = /^\[remote\s+"origin"\]$/i.test(line);
      continue;
    }
    if (inOriginSection) {
      const match = line.match(/^url\s*=\s*(.+)$/i);
      if (match) {
        return match[1].trim();
      }
    }
  }
  return null;
}

function parseGitHeadBranch(headText) {
  if (typeof headText !== 'string') return 'HEAD';
  const trimmed = headText.trim();
  if (!trimmed) return 'HEAD';
  const refPrefix = 'ref: refs/heads/';
  if (trimmed.startsWith(refPrefix)) {
    return trimmed.slice(refPrefix.length).trim() || 'HEAD';
  }
  if (/^[0-9a-f]{7,40}$/i.test(trimmed)) {
    return trimmed.slice(0, 7);
  }
  return 'HEAD';
}

async function resolveGitDir(repoDir) {
  const dotGitPath = path.join(repoDir, '.git');
  try {
    const stat = await fsp.stat(dotGitPath);
    if (stat.isDirectory()) {
      return dotGitPath;
    }
    if (stat.isFile()) {
      const content = await fsp.readFile(dotGitPath, 'utf8');
      const match = content.match(/^gitdir:\s*(.+)$/im);
      if (match) {
        return path.resolve(repoDir, match[1].trim());
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function readLocalGitMetadata(repoDir) {
  const gitDir = await resolveGitDir(repoDir);
  if (!gitDir) return null;

  try {
    const [configText, headText] = await Promise.all([
      fsp.readFile(path.join(gitDir, 'config'), 'utf8').catch(() => ''),
      fsp.readFile(path.join(gitDir, 'HEAD'), 'utf8').catch(() => ''),
    ]);
    const remoteUrl = parseGitConfigOrigin(configText);
    const fullName = parseGitRemoteFullName(remoteUrl);
    if (!fullName) return null;

    return {
      fullName,
      localPath: repoDir,
      branch: parseGitHeadBranch(headText),
      remoteUrl,
    };
  } catch {
    return null;
  }
}

function expandHomePath(rawPath, homedirFn = os.homedir) {
  if (typeof rawPath !== 'string') return '';
  const trimmed = rawPath.trim();
  if (!trimmed) return '';
  if (trimmed === '~') {
    return homedirFn();
  }
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(homedirFn(), trimmed.slice(2));
  }
  return trimmed;
}

function resolveUserPath(rawPath, homedirFn = os.homedir) {
  const expanded = expandHomePath(rawPath, homedirFn);
  return expanded ? path.resolve(expanded) : '';
}

async function scanWorkspaceDirectories(roots, options = {}) {
  const maxDepth =
    typeof options.maxDepth === 'number' && options.maxDepth >= 0
      ? Math.min(options.maxDepth, 6)
      : DEFAULT_MAX_SCAN_DEPTH;
  const maxRepos =
    typeof options.maxRepos === 'number' && options.maxRepos > 0
      ? options.maxRepos
      : MAX_SCANNED_REPOS;
  const homedirFn = typeof options.homedir === 'function' ? options.homedir : os.homedir;
  const detailed = Boolean(options.detailed);

  const uniqueRootEntries = [];
  const seenResolvedRoots = new Set();
  for (const rawRoot of Array.isArray(roots) ? roots : []) {
    if (typeof rawRoot !== 'string' || rawRoot.trim().length === 0) continue;
    const trimmed = rawRoot.trim();
    const resolved = resolveUserPath(trimmed, homedirFn);
    if (!resolved || seenResolvedRoots.has(resolved)) continue;
    seenResolvedRoots.add(resolved);
    uniqueRootEntries.push({ input: trimmed, resolvedPath: resolved });
  }

  const results = [];
  const seenFullNames = new Set();
  const rootStatuses = [];
  const invalidRoots = [];

  async function walk(dirPath, depth, onMatch) {
    if (results.length >= maxRepos) return;

    const meta = await readLocalGitMetadata(dirPath);
    if (meta) {
      if (!seenFullNames.has(meta.fullName)) {
        seenFullNames.add(meta.fullName);
        results.push(meta);
        onMatch();
      }
      // Do not descend into git repositories (avoids submodules/nested clutter)
      return;
    }

    if (depth >= maxDepth) return;

    let entries;
    try {
      entries = await fsp.readdir(dirPath, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (results.length >= maxRepos) break;
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.') || IGNORED_DIRS.has(entry.name)) continue;
      await walk(path.join(dirPath, entry.name), depth + 1, onMatch);
    }
  }

  for (const entry of uniqueRootEntries) {
    try {
      const stat = await fsp.stat(entry.resolvedPath);
      if (!stat.isDirectory()) {
        const status = {
          input: entry.input,
          resolvedPath: entry.resolvedPath,
          valid: false,
          reason: 'not_directory',
          repoCount: 0,
        };
        rootStatuses.push(status);
        invalidRoots.push(status);
        continue;
      }
    } catch (error) {
      const code = error && typeof error === 'object' ? error.code : undefined;
      const status = {
        input: entry.input,
        resolvedPath: entry.resolvedPath,
        valid: false,
        reason: code === 'EACCES' || code === 'EPERM' ? 'permission_denied' : 'not_found',
        repoCount: 0,
      };
      rootStatuses.push(status);
      invalidRoots.push(status);
      continue;
    }

    let rootRepoCount = 0;
    if (results.length < maxRepos) {
      await walk(entry.resolvedPath, 0, () => {
        rootRepoCount += 1;
      });
    }
    rootStatuses.push({
      input: entry.input,
      resolvedPath: entry.resolvedPath,
      valid: true,
      repoCount: rootRepoCount,
    });
  }

  if (detailed) {
    return {
      repos: results,
      rootStatuses,
      invalidRoots,
    };
  }

  return results;
}

function defaultExecFileAsync(file, args) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 3000 }, (error, stdout) => {
      if (error) {
        resolve(null);
        return;
      }
      resolve(typeof stdout === 'string' ? stdout.trim() : '');
    });
  });
}

async function commandExists(command, { platform, execFileAsync }) {
  const lookupCmd = platform === 'win32' ? 'where' : 'which';
  const out = await execFileAsync(lookupCmd, [command]);
  return Boolean(out && out.trim().length > 0);
}

async function detectAvailableTools(deps = {}) {
  const platform = deps.platform || process.platform;
  const execFileAsync = deps.execFileAsync || defaultExecFileAsync;
  const existsSync = deps.existsSync || fs.existsSync;

  const editors = [];
  for (const editor of EDITOR_DEFINITIONS) {
    let available = false;
    let command = editor.commands[0];
    for (const cmd of editor.commands) {
      if (await commandExists(cmd, { platform, execFileAsync })) {
        available = true;
        command = cmd;
        break;
      }
    }
    if (!available && platform === 'darwin' && editor.macApp && existsSync(editor.macApp)) {
      available = true;
      command = editor.macApp;
    }
    editors.push({ id: editor.id, label: editor.label, available, command });
  }

  const terminals = [];
  if (platform === 'darwin') {
    terminals.push({ id: 'default', label: 'Terminal.app', available: true });
    if (existsSync('/Applications/iTerm.app')) {
      terminals.push({ id: 'iterm', label: 'iTerm2', available: true });
    }
    if (existsSync('/Applications/Warp.app')) {
      terminals.push({ id: 'warp', label: 'Warp', available: true });
    }
  } else if (platform === 'win32') {
    const hasWt = await commandExists('wt', { platform, execFileAsync });
    terminals.push({ id: 'default', label: 'Windows Terminal / PowerShell', available: true });
    if (hasWt) {
      terminals.push({ id: 'wt', label: 'Windows Terminal', available: true });
    }
  } else {
    terminals.push({ id: 'default', label: 'System Terminal', available: true });
    for (const term of [
      { id: 'gnome-terminal', label: 'GNOME Terminal', cmd: 'gnome-terminal' },
      { id: 'konsole', label: 'Konsole', cmd: 'konsole' },
      { id: 'alacritty', label: 'Alacritty', cmd: 'alacritty' },
      { id: 'kitty', label: 'Kitty', cmd: 'kitty' },
    ]) {
      if (await commandExists(term.cmd, { platform, execFileAsync })) {
        terminals.push({ id: term.id, label: term.label, available: true });
      }
    }
  }

  const gitAvailable = await commandExists('git', { platform, execFileAsync });
  return { editors, terminals, gitAvailable, platform };
}

function spawnDetachedSafe(command, args, options = {}, spawnFn = spawn) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const settleResolve = (child) => {
      if (settled) return;
      settled = true;
      if (child && typeof child.unref === 'function') {
        child.unref();
      }
      resolve();
    };
    const settleReject = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };

    try {
      const child = spawnFn(command, args, {
        ...options,
        shell: false,
        detached: true,
        stdio: 'ignore',
      });
      if (!child || typeof child.on !== 'function') {
        settleResolve(child);
        return;
      }
      const onError = (error) => settleReject(error);
      const onSpawn = () => settleResolve(child);
      const onClose = (code) => {
        if (code === 0 || code == null) {
          settleResolve(child);
        } else {
          settleReject(new Error(`${command} exited with code ${code}`));
        }
      };
      if (typeof child.once === 'function') {
        child.once('error', onError);
        child.once('spawn', onSpawn);
        child.once('close', onClose);
      } else {
        child.on('error', onError);
        child.on('spawn', onSpawn);
        child.on('close', onClose);
      }
    } catch (error) {
      settleReject(error);
    }
  });
}

function isSafeCloneUrl(url) {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith('-')) return false;
  return (
    /^https?:\/\/\S+$/i.test(trimmed) ||
    /^ssh:\/\/\S+$/i.test(trimmed) ||
    /^[^@\s/-]+@[^:\s/]+:[^\s]+$/.test(trimmed)
  );
}

function normalizeConfig(raw, homedirFn = os.homedir) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const roots = Array.isArray(input.roots)
    ? Array.from(
        new Set(
          input.roots
            .filter((item) => typeof item === 'string' && item.trim().length > 0)
            .map((item) => resolveUserPath(item, homedirFn))
            .filter(Boolean),
        ),
      ).slice(0, 20)
    : [];
  return {
    roots,
    preferredEditor:
      typeof input.preferredEditor === 'string' && input.preferredEditor.trim()
        ? input.preferredEditor.trim()
        : DEFAULT_CONFIG.preferredEditor,
    preferredTerminal:
      typeof input.preferredTerminal === 'string' && input.preferredTerminal.trim()
        ? input.preferredTerminal.trim()
        : DEFAULT_CONFIG.preferredTerminal,
    defaultCloneDir:
      typeof input.defaultCloneDir === 'string' && input.defaultCloneDir.trim()
        ? resolveUserPath(input.defaultCloneDir, homedirFn)
        : roots[0] || '',
  };
}

function getElectronModules(deps) {
  if (deps.electron) return deps.electron;
  try {
    return require('electron');
  } catch {
    return null;
  }
}

function parseGitStatusPorcelainV2(stdout) {
  const lines = typeof stdout === 'string' ? stdout.split(/\r?\n/) : [];
  let branch = null;
  let upstream = null;
  let detached = false;
  let ahead = 0;
  let behind = 0;
  let stagedCount = 0;
  let modifiedCount = 0;
  let untrackedCount = 0;

  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith('# branch.head ')) {
      const value = line.slice('# branch.head '.length).trim();
      if (value === '(detached)') {
        detached = true;
        branch = 'HEAD';
      } else {
        detached = false;
        branch = value || 'HEAD';
      }
      continue;
    }
    if (line.startsWith('# branch.upstream ')) {
      const value = line.slice('# branch.upstream '.length).trim();
      upstream = value || null;
      continue;
    }
    if (line.startsWith('# branch.ab ')) {
      const abMatch = line.match(/# branch\.ab \+(\d+) -(\d+)/);
      if (abMatch) {
        ahead = Number.parseInt(abMatch[1], 10) || 0;
        behind = Number.parseInt(abMatch[2], 10) || 0;
      }
      continue;
    }
    if (line.startsWith('? ')) {
      untrackedCount += 1;
      continue;
    }
    if (line.startsWith('1 ') || line.startsWith('2 ')) {
      const xy = line.slice(2, 4);
      if (xy.length === 2) {
        if (xy[0] !== '.') stagedCount += 1;
        if (xy[1] !== '.') modifiedCount += 1;
      }
      continue;
    }
    if (line.startsWith('u ')) {
      modifiedCount += 1;
    }
  }

  return {
    branch,
    upstream,
    detached,
    dirty: stagedCount > 0 || modifiedCount > 0 || untrackedCount > 0,
    ahead,
    behind,
    stagedCount,
    modifiedCount,
    untrackedCount,
    checkedAt: Date.now(),
    error: null,
  };
}

async function runWithConcurrency(items, concurrency, worker) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];
  const limit = Math.max(
    1,
    Math.min(
      MAX_GIT_CONCURRENCY,
      Number.isInteger(concurrency) ? concurrency : DEFAULT_GIT_CONCURRENCY,
    ),
  );
  const results = new Array(list.length);
  let nextIndex = 0;

  async function runWorker() {
    while (nextIndex < list.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      results[currentIndex] = await worker(list[currentIndex], currentIndex);
    }
  }

  const workers = Array.from({ length: Math.min(limit, list.length) }, () => runWorker());
  await Promise.all(workers);
  return results;
}

function defaultRunGitCommand(repoDir, args, options = {}) {
  const timeout =
    typeof options.timeout === 'number' && options.timeout > 0
      ? options.timeout
      : GIT_STATUS_TIMEOUT_MS;
  const execFileFn = typeof options.execFile === 'function' ? options.execFile : execFile;
  return new Promise((resolve) => {
    execFileFn(
      'git',
      args,
      {
        cwd: repoDir,
        shell: false,
        timeout,
        maxBuffer: 2 * 1024 * 1024,
        env: {
          ...process.env,
          // 后台同步绝不能等待凭据输入：关闭终端提示，并清空 askpass 助手
          // （git 把空的 GIT_ASKPASS 视为未设置，且仍优先于 core.askPass 配置）。
          GIT_TERMINAL_PROMPT: '0',
          GIT_ASKPASS: '',
          SSH_ASKPASS: '',
          // pullRepo 通过 stderr 英文文案识别“无法快进”，固定 C 区域保证可解析。
          LC_ALL: 'C',
        },
      },
      (error, stdout, stderr) => {
        if (error) {
          const timedOut = Boolean(error.killed || error.code === 'ETIMEDOUT');
          resolve({
            ok: false,
            stdout: typeof stdout === 'string' ? stdout : '',
            stderr:
              typeof stderr === 'string' && stderr.trim()
                ? stderr.trim()
                : error.message || 'git command failed',
            code: typeof error.code === 'number' ? error.code : null,
            timedOut,
          });
          return;
        }
        resolve({
          ok: true,
          stdout: typeof stdout === 'string' ? stdout : '',
          stderr: typeof stderr === 'string' ? stderr.trim() : '',
          code: 0,
          timedOut: false,
        });
      },
    );
  });
}

function createLocalWorkspacePlugin({ storage, deps = {} }) {
  const platform = deps.platform || process.platform;
  const spawnFn = deps.spawn || spawn;
  const existsSync = deps.existsSync || fs.existsSync;
  const homedirFn = typeof deps.homedir === 'function' ? deps.homedir : os.homedir;
  const runGit =
    typeof deps.runGitCommand === 'function' ? deps.runGitCommand : defaultRunGitCommand;

  async function loadConfig() {
    if (!storage) return { ...DEFAULT_CONFIG };
    const stored = await storage.get(CONFIG_STORAGE_KEY);
    return normalizeConfig(stored, homedirFn);
  }

  async function saveConfig(nextRaw) {
    const normalized = normalizeConfig(nextRaw, homedirFn);
    if (storage) {
      await storage.set(CONFIG_STORAGE_KEY, normalized);
    }
    return normalized;
  }

  async function openInEditor(localPath, editorId) {
    if (typeof localPath !== 'string' || !localPath.trim()) {
      throw new Error('localPath is required');
    }
    const resolved = resolveUserPath(localPath, homedirFn);
    if (!existsSync(resolved)) {
      throw new Error('Local repository directory does not exist');
    }

    const config = await loadConfig();
    const targetEditor = editorId || config.preferredEditor || 'vscode';
    const def = EDITOR_DEFINITIONS.find((e) => e.id === targetEditor) || EDITOR_DEFINITIONS[0];

    if (platform === 'darwin' && def.macApp && existsSync(def.macApp)) {
      await spawnDetachedSafe('open', ['-a', def.macApp, resolved], {}, spawnFn);
      return { launched: true, editor: def.id, localPath: resolved };
    }

    await spawnDetachedSafe(def.commands[0], [resolved], {}, spawnFn);
    return { launched: true, editor: def.id, localPath: resolved };
  }

  async function openInTerminal(localPath, terminalId) {
    if (typeof localPath !== 'string' || !localPath.trim()) {
      throw new Error('localPath is required');
    }
    const resolved = resolveUserPath(localPath, homedirFn);
    if (!existsSync(resolved)) {
      throw new Error('Local repository directory does not exist');
    }

    const config = await loadConfig();
    const targetTerminal = terminalId || config.preferredTerminal || 'default';

    if (platform === 'darwin') {
      const appName =
        targetTerminal === 'iterm' ? 'iTerm' : targetTerminal === 'warp' ? 'Warp' : 'Terminal';
      await spawnDetachedSafe('open', ['-a', appName, resolved], {}, spawnFn);
      return { launched: true, terminal: targetTerminal, localPath: resolved };
    }

    if (platform === 'win32') {
      if (targetTerminal === 'wt') {
        await spawnDetachedSafe('wt', ['-d', resolved], {}, spawnFn);
      } else {
        await spawnDetachedSafe('powershell.exe', ['-NoExit'], { cwd: resolved }, spawnFn);
      }
      return { launched: true, terminal: targetTerminal, localPath: resolved };
    }

    // Linux
    if (targetTerminal === 'konsole') {
      await spawnDetachedSafe('konsole', ['--workdir', resolved], {}, spawnFn);
    } else if (targetTerminal === 'alacritty') {
      await spawnDetachedSafe('alacritty', ['--working-directory', resolved], {}, spawnFn);
    } else if (targetTerminal === 'kitty') {
      await spawnDetachedSafe('kitty', ['--directory', resolved], {}, spawnFn);
    } else {
      await spawnDetachedSafe('gnome-terminal', ['--working-directory', resolved], {}, spawnFn);
    }
    return { launched: true, terminal: targetTerminal, localPath: resolved };
  }

  async function revealInFolder(localPath) {
    if (typeof localPath !== 'string' || !localPath.trim()) {
      throw new Error('localPath is required');
    }
    const resolved = resolveUserPath(localPath, homedirFn);
    if (!existsSync(resolved)) {
      throw new Error('Local repository directory does not exist');
    }
    const electron = getElectronModules(deps);
    if (electron && electron.shell && typeof electron.shell.showItemInFolder === 'function') {
      electron.shell.showItemInFolder(resolved);
      return { revealed: true, localPath: resolved };
    }
    throw new Error('Electron shell API is unavailable');
  }

  async function selectDirectory() {
    const electron = getElectronModules(deps);
    if (!electron || !electron.dialog || typeof electron.dialog.showOpenDialog !== 'function') {
      return { canceled: true, path: null };
    }
    const res = await electron.dialog.showOpenDialog({
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !Array.isArray(res.filePaths) || res.filePaths.length === 0) {
      return { canceled: true, path: null };
    }
    return { canceled: false, path: res.filePaths[0] };
  }

  async function cloneRepo({ cloneUrl, repoName, targetParentDir }) {
    if (!isSafeCloneUrl(cloneUrl)) {
      throw new Error('Invalid git clone URL');
    }
    const config = await loadConfig();
    const parentDir = resolveUserPath(
      targetParentDir || config.defaultCloneDir || config.roots[0] || '',
      homedirFn,
    );
    if (!parentDir || !existsSync(parentDir)) {
      throw new Error('Target workspace directory is not configured or does not exist');
    }

    const safeFolderName = String(repoName || '')
      .trim()
      .replace(/[^a-zA-Z0-9._-]/g, '-');
    if (!safeFolderName || safeFolderName === '.' || safeFolderName === '..') {
      throw new Error('Invalid repository directory name');
    }

    const destination = path.join(parentDir, safeFolderName);
    if (existsSync(destination)) {
      throw new Error(`Target directory already exists: ${destination}`);
    }

    await new Promise((resolve, reject) => {
      const child = spawnFn('git', ['clone', '--', cloneUrl.trim(), destination], {
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stderr = '';
      if (child.stderr) {
        child.stderr.on('data', (chunk) => {
          stderr += String(chunk);
        });
      }
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(stderr.trim() || `git clone exited with code ${code}`));
        }
      });
    });

    const metadata = await readLocalGitMetadata(destination);
    return (
      metadata || {
        fullName: parseGitRemoteFullName(cloneUrl) || safeFolderName.toLowerCase(),
        localPath: destination,
        branch: 'HEAD',
        remoteUrl: cloneUrl.trim(),
      }
    );
  }

  async function getRepoGitStatus(localPath, options = {}) {
    if (typeof localPath !== 'string' || !localPath.trim()) {
      throw new Error('localPath is required');
    }
    const resolved = resolveUserPath(localPath, homedirFn);
    if (!existsSync(resolved)) {
      return {
        localPath: resolved,
        branch: null,
        upstream: null,
        detached: false,
        dirty: false,
        ahead: 0,
        behind: 0,
        stagedCount: 0,
        modifiedCount: 0,
        untrackedCount: 0,
        checkedAt: Date.now(),
        error: 'Local repository directory does not exist',
      };
    }

    const res = await runGit(resolved, ['status', '--porcelain=v2', '--branch'], {
      timeout: options.timeout || GIT_STATUS_TIMEOUT_MS,
    });
    if (!res.ok) {
      return {
        localPath: resolved,
        branch: null,
        upstream: null,
        detached: false,
        dirty: false,
        ahead: 0,
        behind: 0,
        stagedCount: 0,
        modifiedCount: 0,
        untrackedCount: 0,
        checkedAt: Date.now(),
        error: res.timedOut ? 'git status timed out' : res.stderr || 'git status failed',
      };
    }

    const parsed = parseGitStatusPorcelainV2(res.stdout);
    return {
      localPath: resolved,
      ...parsed,
    };
  }

  async function fetchRepo(localPath, options = {}) {
    if (typeof localPath !== 'string' || !localPath.trim()) {
      throw new Error('localPath is required');
    }
    const resolved = resolveUserPath(localPath, homedirFn);
    if (!existsSync(resolved)) {
      throw new Error('Local repository directory does not exist');
    }
    const fetchRes = await runGit(resolved, ['fetch', '--prune', '--no-tags'], {
      timeout: options.timeout || GIT_NETWORK_TIMEOUT_MS,
    });
    const gitStatus = await getRepoGitStatus(resolved);
    if (!fetchRes.ok) {
      return {
        status: 'failed',
        reason: 'git_error',
        message: fetchRes.timedOut ? 'git fetch timed out' : fetchRes.stderr || 'git fetch failed',
        gitStatus,
      };
    }
    return {
      status: gitStatus.behind > 0 ? 'updated' : 'up_to_date',
      gitStatus,
    };
  }

  async function pullRepo(localPath, options = {}) {
    if (typeof localPath !== 'string' || !localPath.trim()) {
      throw new Error('localPath is required');
    }
    const resolved = resolveUserPath(localPath, homedirFn);
    if (!existsSync(resolved)) {
      return {
        status: 'failed',
        reason: 'git_error',
        message: 'Local repository directory does not exist',
        gitStatus: null,
      };
    }

    const preStatus = await getRepoGitStatus(resolved);
    if (preStatus.error) {
      return {
        status: 'failed',
        reason: 'git_error',
        message: preStatus.error,
        gitStatus: preStatus,
      };
    }
    if (preStatus.detached) {
      return {
        status: 'skipped',
        reason: 'detached_head',
        gitStatus: preStatus,
      };
    }
    if (preStatus.dirty) {
      return {
        status: 'skipped',
        reason: 'dirty_worktree',
        gitStatus: preStatus,
      };
    }
    if (!preStatus.upstream) {
      return {
        status: 'skipped',
        reason: 'no_upstream',
        gitStatus: preStatus,
      };
    }

    let currentStatus = preStatus;
    if (options.fetchFirst !== false) {
      const fetchRes = await runGit(resolved, ['fetch', '--prune', '--no-tags'], {
        timeout: options.timeout || GIT_NETWORK_TIMEOUT_MS,
      });
      if (!fetchRes.ok) {
        return {
          status: 'failed',
          reason: 'git_error',
          message: fetchRes.timedOut
            ? 'git fetch timed out'
            : fetchRes.stderr || 'git fetch failed',
          gitStatus: currentStatus,
        };
      }
      currentStatus = await getRepoGitStatus(resolved);
      if (currentStatus.error) {
        return {
          status: 'failed',
          reason: 'git_error',
          message: currentStatus.error,
          gitStatus: currentStatus,
        };
      }
      if (currentStatus.detached) {
        return { status: 'skipped', reason: 'detached_head', gitStatus: currentStatus };
      }
      if (currentStatus.dirty) {
        return { status: 'skipped', reason: 'dirty_worktree', gitStatus: currentStatus };
      }
      if (!currentStatus.upstream) {
        return { status: 'skipped', reason: 'no_upstream', gitStatus: currentStatus };
      }
    }

    if (currentStatus.ahead > 0 && currentStatus.behind > 0) {
      return {
        status: 'skipped',
        reason: 'diverged',
        gitStatus: currentStatus,
      };
    }

    if (currentStatus.behind === 0) {
      return {
        status: 'up_to_date',
        gitStatus: currentStatus,
      };
    }

    const pullRes = await runGit(resolved, ['pull', '--ff-only'], {
      timeout: options.timeout || GIT_NETWORK_TIMEOUT_MS,
    });
    const postStatus = await getRepoGitStatus(resolved);
    if (!pullRes.ok) {
      const stderrLower = (pullRes.stderr || '').toLowerCase();
      if (
        stderrLower.includes('not possible to fast-forward') ||
        stderrLower.includes('diverging') ||
        stderrLower.includes('diverged')
      ) {
        return {
          status: 'skipped',
          reason: 'diverged',
          message: pullRes.stderr,
          gitStatus: postStatus,
        };
      }
      return {
        status: 'failed',
        reason: 'pull_failed',
        message: pullRes.timedOut ? 'git pull timed out' : pullRes.stderr || 'git pull failed',
        gitStatus: postStatus,
      };
    }

    return {
      status: 'updated',
      gitStatus: postStatus,
    };
  }

  async function batchSyncRepos(payload = {}) {
    const repos = Array.isArray(payload.repos) ? payload.repos : [];
    const mode = payload.mode === 'fetch' ? 'fetch' : 'pull';
    const concurrency = payload.concurrency ?? DEFAULT_GIT_CONCURRENCY;
    const fetchFirst = payload.fetchFirst !== false;

    const results = await runWithConcurrency(repos, concurrency, async (item) => {
      const repoFullName = item && typeof item.repoFullName === 'string' ? item.repoFullName : '';
      const localPath = item && typeof item.localPath === 'string' ? item.localPath : '';
      if (!localPath) {
        return {
          repoFullName,
          localPath,
          status: 'failed',
          reason: 'git_error',
          message: 'localPath is required',
          gitStatus: null,
        };
      }
      try {
        const outcome =
          mode === 'fetch' ? await fetchRepo(localPath) : await pullRepo(localPath, { fetchFirst });
        return {
          repoFullName,
          localPath: resolveUserPath(localPath, homedirFn),
          ...outcome,
        };
      } catch (error) {
        return {
          repoFullName,
          localPath,
          status: 'failed',
          reason: 'git_error',
          message: error instanceof Error ? error.message : String(error),
          gitStatus: null,
        };
      }
    });

    const summary = {
      total: results.length,
      updated: results.filter((r) => r.status === 'updated').length,
      upToDate: results.filter((r) => r.status === 'up_to_date').length,
      skipped: results.filter((r) => r.status === 'skipped').length,
      failed: results.filter((r) => r.status === 'failed').length,
    };

    return { mode, results, summary };
  }

  return {
    async runAction(request) {
      const actionId = request && typeof request.actionId === 'string' ? request.actionId : '';
      const payload =
        request && request.payload && typeof request.payload === 'object' ? request.payload : {};

      try {
        switch (actionId) {
          case 'getConfig': {
            const config = await loadConfig();
            return { success: true, result: { type: 'json', data: config } };
          }
          case 'saveConfig': {
            const config = await saveConfig(payload);
            return { success: true, result: { type: 'json', data: config } };
          }
          case 'selectDirectory': {
            const selected = await selectDirectory();
            return { success: true, result: { type: 'json', data: selected } };
          }
          case 'detectTools': {
            const tools = await detectAvailableTools(deps);
            return { success: true, result: { type: 'json', data: tools } };
          }
          case 'scan': {
            const config = await loadConfig();
            const roots = Array.isArray(payload.roots) ? payload.roots : config.roots;
            const scanResult = await scanWorkspaceDirectories(roots, {
              maxDepth: payload.maxDepth,
              homedir: homedirFn,
              detailed: true,
            });
            return {
              success: true,
              result: {
                type: 'json',
                data: {
                  repos: scanResult.repos,
                  rootStatuses: scanResult.rootStatuses,
                  invalidRoots: scanResult.invalidRoots,
                  scannedAt: new Date().toISOString(),
                },
              },
            };
          }
          case 'openInEditor': {
            const data = await openInEditor(payload.localPath, payload.editorId);
            return { success: true, result: { type: 'json', data } };
          }
          case 'openInTerminal': {
            const data = await openInTerminal(payload.localPath, payload.terminalId);
            return { success: true, result: { type: 'json', data } };
          }
          case 'revealInFolder': {
            const data = await revealInFolder(payload.localPath);
            return { success: true, result: { type: 'json', data } };
          }
          case 'cloneRepo': {
            const data = await cloneRepo(payload);
            return { success: true, result: { type: 'json', data } };
          }
          case 'getGitStatus': {
            if (Array.isArray(payload.repos)) {
              const statuses = await runWithConcurrency(
                payload.repos,
                payload.concurrency ?? DEFAULT_GIT_CONCURRENCY,
                async (item) => {
                  const repoFullName =
                    item && typeof item.repoFullName === 'string' ? item.repoFullName : '';
                  const localPath =
                    item && typeof item.localPath === 'string' ? item.localPath : '';
                  // 与 batchSyncRepos 一致：单条无效条目只影响自身，不让整批状态查询失败。
                  if (!localPath.trim()) {
                    return {
                      repoFullName,
                      localPath,
                      gitStatus: {
                        localPath,
                        branch: null,
                        upstream: null,
                        detached: false,
                        dirty: false,
                        ahead: 0,
                        behind: 0,
                        stagedCount: 0,
                        modifiedCount: 0,
                        untrackedCount: 0,
                        checkedAt: Date.now(),
                        error: 'localPath is required',
                      },
                    };
                  }
                  const gitStatus = await getRepoGitStatus(localPath);
                  return { repoFullName, localPath: gitStatus.localPath, gitStatus };
                },
              );
              return { success: true, result: { type: 'json', data: { statuses } } };
            }
            const gitStatus = await getRepoGitStatus(payload.localPath);
            return { success: true, result: { type: 'json', data: gitStatus } };
          }
          case 'fetchRepo': {
            const data = await fetchRepo(payload.localPath);
            return { success: true, result: { type: 'json', data } };
          }
          case 'pullRepo': {
            const data = await pullRepo(payload.localPath, {
              fetchFirst: payload.fetchFirst !== false,
            });
            return { success: true, result: { type: 'json', data } };
          }
          case 'batchSyncRepos': {
            const data = await batchSyncRepos(payload);
            return { success: true, result: { type: 'json', data } };
          }
          default:
            return {
              success: false,
              error: {
                code: 'PLUGIN_ACTION_NOT_FOUND',
                message: `Unknown local workspace action: ${actionId}`,
              },
            };
        }
      } catch (error) {
        return {
          success: false,
          error: {
            code: 'LOCAL_WORKSPACE_ERROR',
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
    },
  };
}

module.exports = {
  LOCAL_WORKSPACE_PLUGIN_ID,
  expandHomePath,
  parseGitRemoteFullName,
  parseGitConfigOrigin,
  parseGitHeadBranch,
  parseGitStatusPorcelainV2,
  runWithConcurrency,
  defaultRunGitCommand,
  scanWorkspaceDirectories,
  detectAvailableTools,
  createLocalWorkspacePlugin,
};

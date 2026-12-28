'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');

const LOCAL_WORKSPACE_PLUGIN_ID = 'builtin.local-workspace';
const CONFIG_STORAGE_KEY = 'workspaceConfig';
const DEFAULT_MAX_SCAN_DEPTH = 3;
const MAX_SCANNED_REPOS = 1000;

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

async function scanWorkspaceDirectories(roots, options = {}) {
  const maxDepth =
    typeof options.maxDepth === 'number' && options.maxDepth >= 0
      ? Math.min(options.maxDepth, 6)
      : DEFAULT_MAX_SCAN_DEPTH;
  const maxRepos =
    typeof options.maxRepos === 'number' && options.maxRepos > 0
      ? options.maxRepos
      : MAX_SCANNED_REPOS;

  const uniqueRoots = Array.from(
    new Set(
      (Array.isArray(roots) ? roots : [])
        .filter((root) => typeof root === 'string' && root.trim().length > 0)
        .map((root) => path.resolve(root.trim())),
    ),
  );

  const results = [];
  const seenFullNames = new Set();

  async function walk(dirPath, depth) {
    if (results.length >= maxRepos) return;

    const meta = await readLocalGitMetadata(dirPath);
    if (meta) {
      if (!seenFullNames.has(meta.fullName)) {
        seenFullNames.add(meta.fullName);
        results.push(meta);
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
      await walk(path.join(dirPath, entry.name), depth + 1);
    }
  }

  for (const root of uniqueRoots) {
    if (results.length >= maxRepos) break;
    try {
      const stat = await fsp.stat(root);
      if (!stat.isDirectory()) continue;
    } catch {
      continue;
    }
    await walk(root, 0);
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
    try {
      const child = spawnFn(command, args, {
        ...options,
        shell: false,
        detached: true,
        stdio: 'ignore',
      });
      child.on('error', reject);
      if (typeof child.unref === 'function') {
        child.unref();
      }
      resolve();
    } catch (error) {
      reject(error);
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

function normalizeConfig(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const roots = Array.isArray(input.roots)
    ? Array.from(
        new Set(
          input.roots
            .filter((item) => typeof item === 'string' && item.trim().length > 0)
            .map((item) => path.resolve(item.trim())),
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
        ? path.resolve(input.defaultCloneDir.trim())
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

function createLocalWorkspacePlugin({ storage, deps = {} }) {
  const platform = deps.platform || process.platform;
  const spawnFn = deps.spawn || spawn;
  const existsSync = deps.existsSync || fs.existsSync;

  async function loadConfig() {
    if (!storage) return { ...DEFAULT_CONFIG };
    const stored = await storage.get(CONFIG_STORAGE_KEY);
    return normalizeConfig(stored);
  }

  async function saveConfig(nextRaw) {
    const normalized = normalizeConfig(nextRaw);
    if (storage) {
      await storage.set(CONFIG_STORAGE_KEY, normalized);
    }
    return normalized;
  }

  async function openInEditor(localPath, editorId) {
    if (typeof localPath !== 'string' || !localPath.trim()) {
      throw new Error('localPath is required');
    }
    const resolved = path.resolve(localPath);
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
    const resolved = path.resolve(localPath);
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
    const resolved = path.resolve(localPath);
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
    const parentDir = path.resolve(
      targetParentDir || config.defaultCloneDir || config.roots[0] || '',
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
            const repos = await scanWorkspaceDirectories(roots, {
              maxDepth: payload.maxDepth,
            });
            return {
              success: true,
              result: {
                type: 'json',
                data: { repos, scannedAt: new Date().toISOString() },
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
  parseGitRemoteFullName,
  parseGitConfigOrigin,
  parseGitHeadBranch,
  scanWorkspaceDirectories,
  detectAvailableTools,
  createLocalWorkspacePlugin,
};

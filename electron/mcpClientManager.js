'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { writeJsonFileAtomic } = require('./plugins/atomicJsonFile');
const { redactInline, redactMcpPayload } = require('./mcpLocalServer');

const SERVER_KEY = 'github-stars-manager';
const BRIDGE_FILENAME = 'mcp-stdio-bridge.cjs';

function isExecutableFile(candidatePath, platform) {
  if (!candidatePath || typeof candidatePath !== 'string') return false;
  try {
    const stat = fs.statSync(candidatePath);
    if (!stat.isFile()) return false;
    if (platform !== 'win32') {
      fs.accessSync(candidatePath, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function getCommonNodePaths(platform, home, env) {
  if (platform === 'win32') {
    const programFiles = env.ProgramFiles || 'C:\\Program Files';
    const programFilesX86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localAppData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return [
      path.join(programFiles, 'nodejs', 'node.exe'),
      path.join(programFilesX86, 'nodejs', 'node.exe'),
      path.join(localAppData, 'Programs', 'nodejs', 'node.exe'),
      path.join(appData, 'nvm', 'current', 'node.exe'),
      path.join(home, '.volta', 'bin', 'node.exe'),
      path.join(home, 'scoop', 'shims', 'node.exe'),
    ];
  }

  const paths =
    platform === 'darwin'
      ? [
          '/opt/homebrew/bin/node',
          '/usr/local/bin/node',
          '/opt/local/bin/node',
          path.join(home, '.volta', 'bin', 'node'),
          path.join(home, '.asdf', 'shims', 'node'),
          path.join(home, '.mise', 'shims', 'node'),
          path.join(home, '.fnm', 'current', 'bin', 'node'),
        ]
      : [
          '/usr/local/bin/node',
          '/usr/bin/node',
          '/snap/bin/node',
          path.join(home, '.volta', 'bin', 'node'),
          path.join(home, '.asdf', 'shims', 'node'),
          path.join(home, '.mise', 'shims', 'node'),
          path.join(home, '.fnm', 'current', 'bin', 'node'),
        ];

  // Check nvm installed versions (newest first)
  const nvmDir = env.NVM_DIR || path.join(home, '.nvm');
  const nvmVersionsDir = path.join(nvmDir, 'versions', 'node');
  try {
    if (fs.existsSync(nvmVersionsDir)) {
      const entries = fs
        .readdirSync(nvmVersionsDir)
        .filter((name) => name.startsWith('v'))
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const ver of entries) {
        paths.push(path.join(nvmVersionsDir, ver, 'bin', 'node'));
      }
    }
  } catch {
    // Ignore unreadable nvm directory
  }

  return paths;
}

/**
 * Resolve a single consistent Node.js runtime command & env for both external AI client
 * config generation and the built-in Stdio bridge connectivity self-test.
 */
function resolveBridgeRuntime(options = {}) {
  if (
    options.bridgeRuntime &&
    typeof options.bridgeRuntime === 'object' &&
    typeof options.bridgeRuntime.command === 'string'
  ) {
    return options.bridgeRuntime;
  }

  const explicit = options.nodeCommand || options.nodeExecPath;
  if (typeof explicit === 'string' && explicit.trim()) {
    return {
      available: true,
      command: explicit.trim(),
      env: {},
      source: 'override',
      error: null,
    };
  }

  const platform = options.platform || process.platform;
  const home = typeof options.homedir === 'function' ? options.homedir() : os.homedir();
  const env = options.env || process.env;
  const checkExecutable =
    typeof options.isExecutable === 'function'
      ? options.isExecutable
      : (candidate) => isExecutableFile(candidate, platform);

  const binName = platform === 'win32' ? 'node.exe' : 'node';
  const pathEnv = platform === 'win32' ? env.PATH || env.Path || '' : env.PATH || '';
  const pathSep = platform === 'win32' ? ';' : ':';
  const pathDirs = pathEnv
    .split(pathSep)
    .map((dir) => dir.trim())
    .filter(Boolean);

  for (const dir of pathDirs) {
    const candidate = path.join(dir, binName);
    if (checkExecutable(candidate)) {
      return {
        available: true,
        command: candidate,
        env: {},
        source: 'path',
        error: null,
      };
    }
  }

  const commonPaths = Array.isArray(options.commonPaths)
    ? options.commonPaths
    : getCommonNodePaths(platform, home, env);
  for (const candidate of commonPaths) {
    if (checkExecutable(candidate)) {
      return {
        available: true,
        command: candidate,
        env: {},
        source: 'common_path',
        error: null,
      };
    }
  }

  return {
    available: false,
    command: 'node',
    env: {},
    source: 'missing',
    error: 'Node.js runtime not found in PATH or standard desktop installation paths',
  };
}

/**
 * Atomically sync electron/mcpStdioBridge.cjs into userData so external AI clients
 * can invoke a stable real filesystem path even when packaged inside app.asar / AppImage.
 */
function ensureBridgeScriptSynced(userDataDir, options = {}) {
  const sourcePath = options.sourcePath || path.join(__dirname, 'mcpStdioBridge.cjs');
  const targetPath = path.join(userDataDir, BRIDGE_FILENAME);
  const sourceBytes = fs.readFileSync(sourcePath);
  const sourceHash = crypto.createHash('sha256').update(sourceBytes).digest('hex');

  let needsWrite = true;
  try {
    const existingBytes = fs.readFileSync(targetPath);
    const existingHash = crypto.createHash('sha256').update(existingBytes).digest('hex');
    if (existingHash === sourceHash) {
      needsWrite = false;
    }
  } catch {
    needsWrite = true;
  }

  if (needsWrite) {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    const tempPath = `${targetPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tempPath, sourceBytes, { mode: 0o755 });
      fs.renameSync(tempPath, targetPath);
    } catch (err) {
      try {
        fs.unlinkSync(tempPath);
      } catch {
        // Ignore cleanup error
      }
      throw err;
    }
  }

  return targetPath;
}

function getClientDefinitions(options = {}) {
  const platform = options.platform || process.platform;
  const home = typeof options.homedir === 'function' ? options.homedir() : os.homedir();
  const env = options.env || process.env;
  const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const xdgConfig = env.XDG_CONFIG_HOME || path.join(home, '.config');

  const claudeDesktopConfig =
    platform === 'darwin'
      ? path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
      : platform === 'win32'
        ? path.join(appData, 'Claude', 'claude_desktop_config.json')
        : path.join(xdgConfig, 'Claude', 'claude_desktop_config.json');

  const vscodeConfig =
    platform === 'darwin'
      ? path.join(home, 'Library', 'Application Support', 'Code', 'User', 'mcp.json')
      : platform === 'win32'
        ? path.join(appData, 'Code', 'User', 'mcp.json')
        : path.join(xdgConfig, 'Code', 'User', 'mcp.json');

  return [
    {
      id: 'claude-desktop',
      name: 'Claude Desktop',
      configPath: claudeDesktopConfig,
      rootKey: 'mcpServers',
      recommendedTransport: 'stdio',
      detectPaths:
        platform === 'darwin'
          ? [
              '/Applications/Claude.app',
              path.join(home, 'Applications', 'Claude.app'),
              path.dirname(claudeDesktopConfig),
            ]
          : [path.dirname(claudeDesktopConfig)],
    },
    {
      id: 'cursor',
      name: 'Cursor',
      configPath: path.join(home, '.cursor', 'mcp.json'),
      rootKey: 'mcpServers',
      recommendedTransport: 'stdio',
      detectPaths:
        platform === 'darwin'
          ? ['/Applications/Cursor.app', path.join(home, '.cursor')]
          : [path.join(home, '.cursor')],
    },
    {
      id: 'windsurf',
      name: 'Windsurf',
      configPath: path.join(home, '.codeium', 'windsurf', 'mcp_config.json'),
      rootKey: 'mcpServers',
      recommendedTransport: 'stdio',
      detectPaths:
        platform === 'darwin'
          ? ['/Applications/Windsurf.app', path.join(home, '.codeium', 'windsurf')]
          : [path.join(home, '.codeium', 'windsurf')],
    },
    {
      id: 'vscode',
      name: 'VS Code',
      configPath: vscodeConfig,
      rootKey: 'servers',
      recommendedTransport: 'http',
      detectPaths:
        platform === 'darwin'
          ? ['/Applications/Visual Studio Code.app', path.dirname(vscodeConfig)]
          : [path.dirname(vscodeConfig)],
    },
    {
      id: 'claude-code',
      name: 'Claude Code',
      configPath: path.join(home, '.claude.json'),
      rootKey: 'mcpServers',
      recommendedTransport: 'stdio',
      detectPaths: [path.join(home, '.claude.json'), path.join(home, '.claude')],
    },
  ];
}

function buildClientServerEntry(clientDef, mcpConfig, bridgePath, nodeCommandOrRuntime = 'node') {
  const host = mcpConfig?.host || '127.0.0.1';
  const port = mcpConfig?.port || 3927;
  const token = mcpConfig?.token || '';
  const mcpUrl = `http://${host}:${port}/mcp`;

  if (clientDef.recommendedTransport === 'http') {
    return {
      type: 'http',
      url: mcpUrl,
      headers: {
        Authorization: `Bearer ${token}`,
      },
    };
  }

  const runtime =
    nodeCommandOrRuntime && typeof nodeCommandOrRuntime === 'object'
      ? nodeCommandOrRuntime
      : { command: nodeCommandOrRuntime || 'node', env: {} };

  return {
    command: runtime.command || 'node',
    args: [bridgePath, '--url', mcpUrl],
    env: {
      ...(runtime.env || {}),
      GSM_MCP_TOKEN: token,
      GSM_MCP_REDACT: mcpConfig?.redactSensitive === false ? '0' : '1',
    },
  };
}

function extractConfiguredToken(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (entry.env && typeof entry.env.GSM_MCP_TOKEN === 'string') {
    return entry.env.GSM_MCP_TOKEN;
  }
  if (entry.headers && typeof entry.headers.Authorization === 'string') {
    return entry.headers.Authorization.replace(/^Bearer\s+/i, '').trim();
  }
  if (Array.isArray(entry.args)) {
    const idx = entry.args.indexOf('--token');
    if (idx !== -1 && typeof entry.args[idx + 1] === 'string') {
      return entry.args[idx + 1];
    }
    const inline = entry.args.find((arg) => typeof arg === 'string' && arg.startsWith('--token='));
    if (inline) return inline.slice('--token='.length);
  }
  return null;
}

function extractConfiguredUrl(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (typeof entry.url === 'string' && entry.url.trim()) return entry.url.trim();
  if (Array.isArray(entry.args)) {
    const idx = entry.args.indexOf('--url');
    if (idx !== -1 && typeof entry.args[idx + 1] === 'string') {
      return entry.args[idx + 1].trim();
    }
    const inline = entry.args.find((arg) => typeof arg === 'string' && arg.startsWith('--url='));
    if (inline) return inline.slice('--url='.length).trim();
  }
  return null;
}

function extractConfiguredBridgePath(entry) {
  if (!entry || typeof entry !== 'object' || !Array.isArray(entry.args)) return null;
  const first = entry.args[0];
  return typeof first === 'string' && !first.startsWith('--') ? first : null;
}

function extractConfiguredRedact(entry) {
  if (!entry || typeof entry !== 'object') return null;
  let value = null;
  if (entry.env && typeof entry.env.GSM_MCP_REDACT === 'string') {
    const normalized = entry.env.GSM_MCP_REDACT.trim().toLowerCase();
    value = normalized === '0' || normalized === 'false' ? '0' : '1';
  }
  if (Array.isArray(entry.args)) {
    for (const arg of entry.args) {
      if (arg === '--no-redact') value = '0';
      else if (arg === '--redact') value = '1';
    }
  }
  return value;
}

function extractConfiguredCommand(entry) {
  if (!entry || typeof entry !== 'object') return null;
  return typeof entry.command === 'string' && entry.command.trim() ? entry.command.trim() : null;
}

function getClientOutdatedReasons(def, entry, mcpConfig, bridgePath, options = {}) {
  const runtime = resolveBridgeRuntime(options);
  const expected = buildClientServerEntry(def, mcpConfig, bridgePath, runtime);
  const reasons = [];

  const expectedToken = String(mcpConfig?.token || '');
  if (String(extractConfiguredToken(entry) || '') !== expectedToken) {
    reasons.push('token');
  }

  const expectedUrl =
    def.recommendedTransport === 'http'
      ? expected.url
      : expected.args[expected.args.indexOf('--url') + 1];
  if (extractConfiguredUrl(entry) !== expectedUrl) {
    reasons.push('url');
  }

  if (def.recommendedTransport !== 'http') {
    if (bridgePath && extractConfiguredBridgePath(entry) !== bridgePath) {
      reasons.push('bridge_path');
    }
    const expectedRedact = mcpConfig?.redactSensitive === false ? '0' : '1';
    if (extractConfiguredRedact(entry) !== expectedRedact) {
      reasons.push('redact_sensitive');
    }
    if (extractConfiguredCommand(entry) !== expected.command) {
      reasons.push('runtime_command');
    }
  }

  return reasons;
}

function isClientEntryOutdated(def, entry, mcpConfig, bridgePath, options = {}) {
  return getClientOutdatedReasons(def, entry, mcpConfig, bridgePath, options).length > 0;
}

function readExistingClientJson(configPath) {
  if (!fs.existsSync(configPath)) {
    return { exists: false, valid: true, data: {}, raw: '' };
  }
  const raw = fs.readFileSync(configPath, 'utf8');
  if (!raw.trim()) {
    return { exists: true, valid: true, data: {}, raw };
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        exists: true,
        valid: false,
        errorCode: 'INVALID_JSON_ROOT',
        error: 'Configuration root must be a JSON object',
        raw,
      };
    }
    return { exists: true, valid: true, data: parsed, raw };
  } catch (err) {
    return {
      exists: true,
      valid: false,
      errorCode: 'INVALID_JSON',
      error: err instanceof Error ? err.message : String(err),
      raw,
    };
  }
}

function computeSimpleDiffLines(beforeText, afterText) {
  const beforeLines = beforeText ? beforeText.split('\n') : [];
  const afterLines = afterText ? afterText.split('\n') : [];
  const beforeSet = new Set(beforeLines);
  const afterSet = new Set(afterLines);
  const diff = [];

  for (const line of beforeLines) {
    if (!afterSet.has(line)) {
      diff.push({ type: 'removed', text: line });
    }
  }
  for (const line of afterLines) {
    if (!beforeSet.has(line)) {
      diff.push({ type: 'added', text: line });
    } else {
      diff.push({ type: 'context', text: line });
    }
  }
  return diff;
}

function detectClients({ mcpConfig, bridgePath, options = {} }) {
  const defs = getClientDefinitions(options);
  const runtime = resolveBridgeRuntime(options);
  const resolvedOptions = { ...options, bridgeRuntime: runtime };

  return defs.map((def) => {
    const installed = def.detectPaths.some((candidate) => {
      try {
        return fs.existsSync(candidate);
      } catch {
        return false;
      }
    });

    const configDir = path.dirname(def.configPath);
    let configDirExists = false;
    try {
      configDirExists = fs.existsSync(configDir);
    } catch {
      // Keep false when directory cannot be probed
    }

    const parsed = readExistingClientJson(def.configPath);
    let status = installed ? 'not_configured' : 'not_installed';
    let configError = null;
    let outdatedReasons = [];

    if (!parsed.valid) {
      configError = parsed.error || parsed.errorCode;
      status = installed ? 'not_configured' : 'not_installed';
    } else if (parsed.exists) {
      const container = parsed.data[def.rootKey];
      const existingEntry =
        container && typeof container === 'object' && !Array.isArray(container)
          ? container[SERVER_KEY]
          : null;
      if (existingEntry) {
        outdatedReasons = getClientOutdatedReasons(
          def,
          existingEntry,
          mcpConfig,
          bridgePath,
          resolvedOptions,
        );
        status = outdatedReasons.length > 0 ? 'token_outdated' : 'configured';
      }
    }

    return {
      id: def.id,
      name: def.name,
      installed,
      configPath: def.configPath,
      configDir,
      configDirExists,
      recommendedTransport: def.recommendedTransport,
      status,
      outdatedReasons,
      configError,
    };
  });
}

function buildBackupPath(configPath, now = new Date()) {
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  return `${configPath}.${stamp}.bak`;
}

function buildClientConfigState({ clientId, mcpConfig, bridgePath, options = {} }) {
  const def = getClientDefinitions(options).find((item) => item.id === clientId);
  if (!def) {
    return { ok: false, errorCode: 'UNKNOWN_CLIENT', error: `Unknown client: ${clientId}` };
  }

  const parsed = readExistingClientJson(def.configPath);
  if (!parsed.valid) {
    return {
      ok: false,
      errorCode: parsed.errorCode || 'INVALID_JSON',
      error: parsed.error || 'Target JSON file is invalid',
      configPath: def.configPath,
      configDir: path.dirname(def.configPath),
    };
  }

  const existingSection = parsed.data[def.rootKey];
  if (
    existingSection !== undefined &&
    (typeof existingSection !== 'object' ||
      existingSection === null ||
      Array.isArray(existingSection))
  ) {
    return {
      ok: false,
      errorCode: 'INVALID_SECTION',
      error: `Field "${def.rootKey}" must be a JSON object`,
      configPath: def.configPath,
      configDir: path.dirname(def.configPath),
    };
  }

  const runtime = resolveBridgeRuntime(options);
  const entry = buildClientServerEntry(def, mcpConfig, bridgePath, runtime);
  const merged = {
    ...parsed.data,
    [def.rootKey]: {
      ...(existingSection || {}),
      [SERVER_KEY]: entry,
    },
  };

  return { ok: true, def, parsed, merged };
}

function previewClientConfig({ clientId, mcpConfig, bridgePath, options = {} }) {
  const state = buildClientConfigState({ clientId, mcpConfig, bridgePath, options });
  if (!state.ok) return state;

  const { def, parsed, merged } = state;
  const redactedBefore = redactMcpPayload(parsed.data);
  const redactedAfter = redactMcpPayload(merged);
  const beforeFormatted = parsed.exists ? `${JSON.stringify(redactedBefore, null, 2)}\n` : '';
  const afterFormatted = `${JSON.stringify(redactedAfter, null, 2)}\n`;
  const backupPath = parsed.exists ? buildBackupPath(def.configPath) : null;

  return {
    ok: true,
    clientId: def.id,
    clientName: def.name,
    configPath: def.configPath,
    configDir: path.dirname(def.configPath),
    backupPath,
    recommendedTransport: def.recommendedTransport,
    beforeJson: beforeFormatted,
    afterJson: afterFormatted,
    diffLines: computeSimpleDiffLines(beforeFormatted, afterFormatted),
    mergedObject: redactedAfter,
  };
}

function applyClientConfig({ clientId, mcpConfig, bridgePath, options = {} }) {
  const state = buildClientConfigState({ clientId, mcpConfig, bridgePath, options });
  if (!state.ok) {
    return state;
  }
  const { def, merged } = state;

  let createdBackupPath = null;
  if (fs.existsSync(def.configPath)) {
    createdBackupPath = buildBackupPath(def.configPath);
    fs.copyFileSync(def.configPath, createdBackupPath);
  }

  writeJsonFileAtomic(def.configPath, merged);

  return {
    ok: true,
    clientId: def.id,
    clientName: def.name,
    configPath: def.configPath,
    configDir: path.dirname(def.configPath),
    backupPath: createdBackupPath,
  };
}

/**
 * End-to-end Stdio bridge self-test: spawns the synced bridge script using the exact same
 * runtime command & environment written to external AI client configs, sends JSON-RPC
 * `initialize` followed by `tools/list`, and returns latency, tool count & runtime info.
 */
function testBridgeConnection({
  mcpConfig,
  bridgePath,
  timeoutMs = 8000,
  nodeExecPath,
  bridgeRuntime,
  options = {},
}) {
  const host = mcpConfig?.host || '127.0.0.1';
  const port = mcpConfig?.port || 3927;
  const token = mcpConfig?.token || '';
  const mcpUrl = `http://${host}:${port}/mcp`;
  const startedAt = Date.now();
  const runtimeOptions = { ...options };
  if (bridgeRuntime !== undefined) runtimeOptions.bridgeRuntime = bridgeRuntime;
  if (nodeExecPath !== undefined) runtimeOptions.nodeExecPath = nodeExecPath;
  const runtime = resolveBridgeRuntime(runtimeOptions);

  if (!runtime.available) {
    return Promise.resolve({
      ok: false,
      latencyMs: Date.now() - startedAt,
      toolCount: 0,
      runtimeCommand: runtime.command,
      runtimeSource: runtime.source,
      error: runtime.error || 'Node.js runtime not found in PATH or standard installation paths',
    });
  }

  return new Promise((resolve) => {
    const childEnv = {
      ...process.env,
      ...(runtime.env || {}),
      GSM_MCP_TOKEN: token,
      GSM_MCP_REDACT: mcpConfig?.redactSensitive === false ? '0' : '1',
    };
    if (
      !runtime.env ||
      !Object.prototype.hasOwnProperty.call(runtime.env, 'ELECTRON_RUN_AS_NODE')
    ) {
      delete childEnv.ELECTRON_RUN_AS_NODE;
    }

    const child = spawn(runtime.command, [bridgePath, '--url', mcpUrl], {
      env: childEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let settled = false;
    let buffer = '';
    let stderrText = '';
    let serverName = '';

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore kill error
      }
      resolve({
        runtimeCommand: runtime.command,
        runtimeSource: runtime.source,
        ...result,
      });
    };

    const timer = setTimeout(() => {
      finish({
        ok: false,
        latencyMs: Date.now() - startedAt,
        toolCount: 0,
        error: 'Stdio bridge handshake timed out',
      });
    }, timeoutMs);

    child.stderr.on('data', (chunk) => {
      stderrText += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      finish({
        ok: false,
        latencyMs: Date.now() - startedAt,
        toolCount: 0,
        error: redactInline(err instanceof Error ? err.message : String(err)),
      });
    });

    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let msg;
        try {
          msg = JSON.parse(trimmed);
        } catch {
          continue;
        }
        if (msg.id === 1) {
          if (msg.error) {
            finish({
              ok: false,
              latencyMs: Date.now() - startedAt,
              toolCount: 0,
              error: redactInline(msg.error.message || 'Initialize failed'),
            });
            return;
          }
          serverName = msg.result?.serverInfo?.name || 'github-stars-manager';
          child.stdin.write(
            `${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`,
          );
        } else if (msg.id === 2) {
          if (msg.error) {
            finish({
              ok: false,
              latencyMs: Date.now() - startedAt,
              toolCount: 0,
              error: redactInline(msg.error.message || 'tools/list failed'),
            });
            return;
          }
          const tools = Array.isArray(msg.result?.tools) ? msg.result.tools : [];
          finish({
            ok: true,
            latencyMs: Date.now() - startedAt,
            toolCount: tools.length,
            serverName,
          });
        }
      }
    });

    child.on('close', (code) => {
      if (!settled) {
        finish({
          ok: false,
          latencyMs: Date.now() - startedAt,
          toolCount: 0,
          error: redactInline(stderrText.trim() || `Bridge exited with code ${code}`),
        });
      }
    });

    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'gsm-self-test', version: '1.0.0' },
        },
      })}\n`,
    );
  });
}

module.exports = {
  SERVER_KEY,
  applyClientConfig,
  detectClients,
  ensureBridgeScriptSynced,
  getClientDefinitions,
  getClientOutdatedReasons,
  isClientEntryOutdated,
  previewClientConfig,
  resolveBridgeRuntime,
  testBridgeConnection,
};

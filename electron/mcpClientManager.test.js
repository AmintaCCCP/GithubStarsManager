'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  SERVER_KEY,
  applyClientConfig,
  detectClients,
  ensureBridgeScriptSynced,
  getClientOutdatedReasons,
  previewClientConfig,
  resolveBridgeRuntime,
  testBridgeConnection,
} = require('./mcpClientManager');
const { createMcpLocalServer } = require('./mcpLocalServer');

test('ensureBridgeScriptSynced copies bridge by SHA-256 hash idempotently', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-bridge-sync-'));
  try {
    const p1 = ensureBridgeScriptSynced(tmpDir);
    assert.ok(fs.existsSync(p1));
    const stat1 = fs.statSync(p1);
    const p2 = ensureBridgeScriptSynced(tmpDir);
    assert.equal(p1, p2);
    const stat2 = fs.statSync(p2);
    assert.equal(stat1.ino, stat2.ino);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('detectClients, previewClientConfig, and applyClientConfig preserve existing servers and create .bak backup', () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-mcp-home-'));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-mcp-ud-'));
  try {
    const cursorDir = path.join(homeDir, '.cursor');
    const cursorConfigPath = path.join(cursorDir, 'mcp.json');
    fs.mkdirSync(cursorDir, { recursive: true });
    fs.writeFileSync(
      cursorConfigPath,
      JSON.stringify({ mcpServers: { otherServer: { command: 'npx', args: ['other'] } } }, null, 2),
      'utf8',
    );

    const bridgePath = ensureBridgeScriptSynced(userDataDir);
    const mcpConfig = { enabled: true, host: '127.0.0.1', port: 3927, token: 'gsm_mcp_token_1' };
    const opts = { platform: 'linux', homedir: () => homeDir, env: {} };

    const detectedBefore = detectClients({ mcpConfig, bridgePath, options: opts });
    const cursorBefore = detectedBefore.find((c) => c.id === 'cursor');
    assert.equal(cursorBefore.installed, true);
    assert.equal(cursorBefore.status, 'not_configured');

    const preview = previewClientConfig({
      clientId: 'cursor',
      mcpConfig,
      bridgePath,
      options: opts,
    });
    assert.equal(preview.ok, true);
    assert.ok(preview.backupPath && preview.backupPath.endsWith('.bak'));

    const applied = applyClientConfig({ clientId: 'cursor', mcpConfig, bridgePath, options: opts });
    assert.equal(applied.ok, true);
    assert.ok(applied.backupPath && fs.existsSync(applied.backupPath));

    const written = JSON.parse(fs.readFileSync(cursorConfigPath, 'utf8'));
    assert.deepEqual(written.mcpServers.otherServer, { command: 'npx', args: ['other'] });
    assert.equal(written.mcpServers['github-stars-manager'].env.GSM_MCP_TOKEN, 'gsm_mcp_token_1');

    const detectedAfter = detectClients({ mcpConfig, bridgePath, options: opts });
    assert.equal(detectedAfter.find((c) => c.id === 'cursor').status, 'configured');

    // Token rotated -> status becomes token_outdated
    const detectedOutdated = detectClients({
      mcpConfig: { ...mcpConfig, token: 'gsm_mcp_token_2' },
      bridgePath,
      options: opts,
    });
    assert.equal(detectedOutdated.find((c) => c.id === 'cursor').status, 'token_outdated');
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('previewClientConfig redacts every display field while applyClientConfig writes the raw merged config', () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-mcp-preview-redact-'));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-mcp-preview-ud-'));
  try {
    const cursorDir = path.join(homeDir, '.cursor');
    const cursorConfigPath = path.join(cursorDir, 'mcp.json');
    fs.mkdirSync(cursorDir, { recursive: true });
    const inertArgToken = ['INERT_ARG', 'TOKEN', '7890'].join('_');
    const otherServer = {
      command: 'node',
      args: ['--token=' + inertArgToken, ['AKIA', '1234567890ABCDEF'].join('')],
      env: {
        accessToken: 'alpha-access-1234',
        githubToken: 'alpha-github-5678',
      },
      headers: {
        Authorization: 'Bearer INERT_BEARER_TOKEN',
        'x-api-key': 'INERT_XAPIKEY',
      },
    };
    fs.writeFileSync(
      cursorConfigPath,
      JSON.stringify({ mcpServers: { otherServer } }, null, 2),
      'utf8',
    );

    const bridgePath = ensureBridgeScriptSynced(userDataDir);
    const mcpConfig = {
      enabled: true,
      host: '127.0.0.1',
      port: 3927,
      token: ['gsm_mcp', 'new', 'token', '1234'].join('_'),
      redactSensitive: true,
    };
    const options = { platform: 'linux', homedir: () => homeDir, env: {} };

    const preview = previewClientConfig({
      clientId: 'cursor',
      mcpConfig,
      bridgePath,
      options,
    });
    assert.equal(preview.ok, true);
    const previewText = JSON.stringify(preview);
    for (const secret of [
      otherServer.env.accessToken,
      otherServer.env.githubToken,
      otherServer.headers.Authorization,
      otherServer.headers['x-api-key'],
      inertArgToken,
      otherServer.args[1],
      mcpConfig.token,
    ]) {
      assert.equal(previewText.includes(secret), false, `preview leaked: ${secret}`);
    }
    assert.ok(Array.isArray(preview.diffLines));
    assert.ok(
      preview.diffLines.every(
        (line) => typeof line.type === 'string' && typeof line.text === 'string',
      ),
    );
    assert.notEqual(
      preview.mergedObject.mcpServers.otherServer.env.accessToken,
      otherServer.env.accessToken,
    );

    const applied = applyClientConfig({
      clientId: 'cursor',
      mcpConfig,
      bridgePath,
      options,
    });
    assert.equal(applied.ok, true);
    const written = JSON.parse(fs.readFileSync(cursorConfigPath, 'utf8'));
    assert.deepEqual(written.mcpServers.otherServer, otherServer);
    assert.equal(written.mcpServers[SERVER_KEY].env.GSM_MCP_TOKEN, mcpConfig.token);
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('detectClients flags endpoint, bridge path, redaction, and missing-token drift', () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-mcp-detect-drift-'));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-mcp-detect-ud-'));
  try {
    const cursorDir = path.join(homeDir, '.cursor');
    const cursorConfigPath = path.join(cursorDir, 'mcp.json');
    fs.mkdirSync(cursorDir, { recursive: true });
    fs.writeFileSync(cursorConfigPath, '{}', 'utf8');

    const bridgePath = ensureBridgeScriptSynced(userDataDir);
    const mcpConfig = {
      enabled: true,
      host: '127.0.0.1',
      port: 3927,
      token: 'gsm_mcp_token_1',
      redactSensitive: true,
    };
    const options = { platform: 'linux', homedir: () => homeDir, env: {} };
    const applied = applyClientConfig({ clientId: 'cursor', mcpConfig, bridgePath, options });
    assert.equal(applied.ok, true);

    const statusOf = (overrides = {}) =>
      detectClients({
        mcpConfig: overrides.mcpConfig || mcpConfig,
        bridgePath: overrides.bridgePath || bridgePath,
        options,
      }).find((client) => client.id === 'cursor').status;

    assert.equal(statusOf(), 'configured');
    assert.equal(statusOf({ mcpConfig: { ...mcpConfig, port: 3928 } }), 'token_outdated');
    assert.equal(
      statusOf({ bridgePath: path.join(userDataDir, 'other-bridge.cjs') }),
      'token_outdated',
    );
    assert.equal(
      statusOf({ mcpConfig: { ...mcpConfig, redactSensitive: false } }),
      'token_outdated',
    );

    const written = JSON.parse(fs.readFileSync(cursorConfigPath, 'utf8'));
    delete written.mcpServers[SERVER_KEY].env.GSM_MCP_TOKEN;
    fs.writeFileSync(cursorConfigPath, JSON.stringify(written, null, 2), 'utf8');
    assert.equal(statusOf(), 'token_outdated');
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('previewClientConfig aborts safely when target JSON is corrupted', () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-mcp-corrupt-'));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-mcp-ud2-'));
  try {
    const cursorDir = path.join(homeDir, '.cursor');
    fs.mkdirSync(cursorDir, { recursive: true });
    fs.writeFileSync(path.join(cursorDir, 'mcp.json'), '{ invalid json', 'utf8');

    const bridgePath = ensureBridgeScriptSynced(userDataDir);
    const preview = previewClientConfig({
      clientId: 'cursor',
      mcpConfig: { enabled: true, host: '127.0.0.1', port: 3927, token: 'tok' },
      bridgePath,
      options: { platform: 'linux', homedir: () => homeDir, env: {} },
    });
    assert.equal(preview.ok, false);
    assert.equal(preview.errorCode, 'INVALID_JSON');
    assert.equal(preview.configDir, cursorDir);
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('testBridgeConnection performs real stdio initialize + tools/list handshake and redacts sensitive tool payloads', async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-mcp-e2e-'));
  const port = 43900 + Math.floor(Math.random() * 1000);
  const token = 'gsm_mcp_test_secret_token_12345';
  const state = {
    config: { enabled: true, host: '127.0.0.1', port, token, redactSensitive: true },
    snapshot: {
      repositories: [
        {
          id: 101,
          name: 'secret-notes',
          full_name: 'alice/secret-notes',
          html_url: 'https://github.com/alice/secret-notes',
          description: `Uses ${['ghp_', 'abcdefghijklmnop', 'qrstuvwxyz', '123456'].join('')} and https://user:pass@example.com/hook?token=mysecret`,
          language: 'TypeScript',
          stargazers_count: 42,
          forks_count: 2,
          forks: 2,
          topics: [],
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-02T00:00:00Z',
          pushed_at: '2026-01-02T00:00:00Z',
        },
      ],
      releases: [],
      categories: [],
    },
  };
  const mcpServer = createMcpLocalServer(() => state);
  try {
    const started = await mcpServer.start();
    assert.equal(started.success, true);

    const bridgePath = ensureBridgeScriptSynced(userDataDir);
    const testResult = await testBridgeConnection({
      mcpConfig: state.config,
      bridgePath,
      nodeExecPath: process.execPath,
    });
    assert.equal(testResult.ok, true, testResult.error);
    assert.ok(testResult.toolCount > 0);
    assert.equal(testResult.serverName, 'github-stars-manager');

    // Verify sensitive field redaction on tools/call response
    const resp = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 99,
        method: 'tools/call',
        params: { name: 'gsm_get_repo', arguments: { full_name: 'alice/secret-notes' } },
      }),
    });
    const payload = await resp.json();
    const text = payload?.result?.content?.[0]?.text || '';
    assert.ok(
      !text.includes(['ghp_', 'abcdefghijklmnop', 'qrstuvwxyz', '123456'].join('')),
      'GitHub token must be redacted',
    );
    assert.ok(!text.includes('user:pass'), 'URL credentials must be redacted');
    assert.ok(!text.includes('mysecret'), 'URL token query param must be redacted');
  } finally {
    await mcpServer.stop();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('resolveBridgeRuntime resolves from PATH or common paths and reports missing cleanly without fake fallback', async () => {
  const fromPath = resolveBridgeRuntime({
    platform: 'darwin',
    env: { PATH: '/custom/bin:/usr/bin' },
    commonPaths: [],
    isExecutable: (p) => p === '/custom/bin/node',
  });
  assert.equal(fromPath.available, true);
  assert.equal(fromPath.command, '/custom/bin/node');
  assert.equal(fromPath.source, 'path');

  const fromCommon = resolveBridgeRuntime({
    platform: 'darwin',
    env: { PATH: '' },
    commonPaths: ['/opt/homebrew/bin/node', '/usr/local/bin/node'],
    isExecutable: (p) => p === '/opt/homebrew/bin/node',
  });
  assert.equal(fromCommon.available, true);
  assert.equal(fromCommon.command, '/opt/homebrew/bin/node');
  assert.equal(fromCommon.source, 'common_path');

  const missing = resolveBridgeRuntime({
    platform: 'linux',
    env: { PATH: '' },
    commonPaths: [],
    isExecutable: () => false,
  });
  assert.equal(missing.available, false);
  assert.equal(missing.command, 'node');
  assert.equal(missing.source, 'missing');

  // Self-test must fail honestly when runtime is missing (no silent ELECTRON_RUN_AS_NODE fallback)
  const selfTestRes = await testBridgeConnection({
    mcpConfig: { enabled: true, host: '127.0.0.1', port: 3927, token: 'tok' },
    bridgePath: '/tmp/bridge.cjs',
    bridgeRuntime: missing,
  });
  assert.equal(selfTestRes.ok, false);
  assert.equal(selfTestRes.runtimeSource, 'missing');
  assert.ok(selfTestRes.error);
});

test('detectClients and getClientOutdatedReasons return structured drift reasons across all 5 dimensions', () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-mcp-reasons-'));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-mcp-reasons-ud-'));
  try {
    const cursorDir = path.join(homeDir, '.cursor');
    const cursorConfigPath = path.join(cursorDir, 'mcp.json');
    fs.mkdirSync(cursorDir, { recursive: true });
    fs.writeFileSync(cursorConfigPath, '{}', 'utf8');

    const bridgePath = ensureBridgeScriptSynced(userDataDir);
    const mcpConfig = {
      enabled: true,
      host: '127.0.0.1',
      port: 3927,
      token: 'gsm_mcp_token_1',
      redactSensitive: true,
    };
    const runtimeA = {
      available: true,
      command: '/opt/homebrew/bin/node',
      env: {},
      source: 'common_path',
      error: null,
    };
    const runtimeB = {
      available: true,
      command: '/usr/local/bin/node',
      env: {},
      source: 'path',
      error: null,
    };
    const baseOpts = {
      platform: 'darwin',
      homedir: () => homeDir,
      env: {},
      bridgeRuntime: runtimeA,
    };

    const applied = applyClientConfig({
      clientId: 'cursor',
      mcpConfig,
      bridgePath,
      options: baseOpts,
    });
    assert.equal(applied.ok, true);

    const written = JSON.parse(fs.readFileSync(cursorConfigPath, 'utf8'));
    assert.equal(written.mcpServers[SERVER_KEY].command, '/opt/homebrew/bin/node');

    const cursorMatch = detectClients({ mcpConfig, bridgePath, options: baseOpts }).find(
      (c) => c.id === 'cursor',
    );
    assert.equal(cursorMatch.status, 'configured');
    assert.deepEqual(cursorMatch.outdatedReasons, []);

    const cursorDrifted = detectClients({
      mcpConfig: { ...mcpConfig, token: 'gsm_mcp_token_2', port: 3928, redactSensitive: false },
      bridgePath: path.join(userDataDir, 'new-bridge.cjs'),
      options: { ...baseOpts, bridgeRuntime: runtimeB },
    }).find((c) => c.id === 'cursor');

    assert.equal(cursorDrifted.status, 'token_outdated');
    assert.deepEqual(cursorDrifted.outdatedReasons, [
      'token',
      'url',
      'bridge_path',
      'redact_sensitive',
      'runtime_command',
    ]);
    assert.equal(typeof getClientOutdatedReasons, 'function');
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('testBridgeConnection honors options.bridgeRuntime consistently with detect/preview/apply', async () => {
  const missingRuntime = {
    available: false,
    command: '/custom/missing/node',
    env: {},
    source: 'missing',
    error: 'Custom runtime missing',
  };
  const res = await testBridgeConnection({
    mcpConfig: { enabled: true, host: '127.0.0.1', port: 3927, token: 'tok' },
    bridgePath: '/tmp/bridge.cjs',
    options: { bridgeRuntime: missingRuntime },
  });
  assert.equal(res.ok, false);
  assert.equal(res.runtimeCommand, '/custom/missing/node');
  assert.equal(res.runtimeSource, 'missing');
  assert.equal(res.error, 'Custom runtime missing');
});

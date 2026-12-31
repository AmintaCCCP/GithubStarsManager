'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  applyClientConfig,
  detectClients,
  ensureBridgeScriptSynced,
  previewClientConfig,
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

    const detectedBefore = detectClients({ mcpConfig, options: opts });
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

    const detectedAfter = detectClients({ mcpConfig, options: opts });
    assert.equal(detectedAfter.find((c) => c.id === 'cursor').status, 'configured');

    // Token rotated -> status becomes token_outdated
    const detectedOutdated = detectClients({
      mcpConfig: { ...mcpConfig, token: 'gsm_mcp_token_2' },
      options: opts,
    });
    assert.equal(detectedOutdated.find((c) => c.id === 'cursor').status, 'token_outdated');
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
          description:
            `Uses ${['ghp_', 'abcdefghijklmnop', 'qrstuvwxyz', '123456'].join('')} and https://user:pass@example.com/hook?token=mysecret`,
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

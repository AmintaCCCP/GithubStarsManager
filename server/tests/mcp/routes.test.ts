import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// Isolate DB before importing app modules that call getDb()
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-mcp-'));
process.env.DB_PATH = path.join(tmpDir, 'test.db');
process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.API_SECRET = 'test-api-secret';

async function canOpenSqlite(): Promise<boolean> {
  try {
    const Database = (await import('better-sqlite3')).default;
    const db = new Database(':memory:');
    db.close();
    return true;
  } catch {
    return false;
  }
}

const dbAvailable = await canOpenSqlite();
// DB-backed suites skip instead of failing when the native sqlite binding cannot
// be opened (e.g. Node 26 without a rebuildable better-sqlite3); the pure-unit
// suites below always run.
const describeIfDb = dbAvailable ? describe : describe.skip;

describeIfDb('MCP admin + transport auth', () => {
  let request: typeof import('supertest');
  let app: import('express').Express;
  let closeDb: () => void;
  let getMcpTokenPlain: () => string | null;
  let setMcpEnabled: (v: boolean) => void;
  let ensureMcpToken: () => string;
  let isMcpEnabled: () => boolean;

  beforeAll(async () => {
    const conn = await import('../../src/db/connection.js');
    const migrations = await import('../../src/db/migrations.js');
    const index = await import('../../src/index.js');
    const settings = await import('../../src/mcp/settings.js');
    const supertest = await import('supertest');

    request = supertest.default;
    closeDb = conn.closeDb;
    getMcpTokenPlain = settings.getMcpTokenPlain;
    setMcpEnabled = settings.setMcpEnabled;
    ensureMcpToken = settings.ensureMcpToken;
    isMcpEnabled = settings.isMcpEnabled;

    const db = conn.getDb();
    migrations.runMigrations(db);
    db.prepare(
      `INSERT INTO repositories (id, name, full_name, description, html_url, stargazers_count, language, owner_login, topics, ai_summary, ai_tags)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      1,
      'alpha',
      'acme/alpha',
      'offline CRDT',
      'https://github.com/acme/alpha',
      42,
      'Rust',
      'acme',
      '[]',
      'A CRDT library',
      JSON.stringify(['crdt']),
    );
    // Default: MCP off — mount must not mint tokens
    setMcpEnabled(false);
    app = index.createApp();
  });

  afterAll(() => {
    try {
      closeDb();
    } catch {
      /* ignore */
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('does not create token on app mount when MCP disabled', () => {
    expect(isMcpEnabled()).toBe(false);
    // token may be absent
    expect(getMcpTokenPlain()).toBeNull();
  });

  it('GET /api/mcp/status requires API secret', async () => {
    const res = await request(app).get('/api/mcp/status');
    expect(res.status).toBe(401);
  });

  it('returns disabled status without minting token', async () => {
    const res = await request(app)
      .get('/api/mcp/status')
      .set('Authorization', 'Bearer test-api-secret');
    expect(res.status).toBe(200);
    expect(res.body.enabled).toBe(false);
    expect(res.body.token).toBe('');
  });

  it('rejects /mcp with 404 when disabled (no surface leak)', async () => {
    const res = await request(app)
      .post('/mcp')
      .send({ jsonrpc: '2.0', method: 'initialize', id: 1 });
    expect(res.status).toBe(404);
  });

  it('enables MCP, mints token, and accepts initialize', async () => {
    const enable = await request(app)
      .put('/api/mcp/config')
      .set('Authorization', 'Bearer test-api-secret')
      .send({ enabled: true });
    expect(enable.status).toBe(200);
    expect(enable.body.enabled).toBe(true);
    expect(String(enable.body.token)).toMatch(/^gsm_mcp_/);

    const token = enable.body.token as string;
    const res = await request(app)
      .post('/mcp')
      .set('Authorization', `Bearer ${token}`)
      .set('Accept', 'application/json, text/event-stream')
      .set('Content-Type', 'application/json')
      .send({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'test', version: '1.0.0' },
        },
      });
    expect([200, 202]).toContain(res.status);
  });

  it('rejects wrong MCP token with 401 when enabled', async () => {
    ensureMcpToken();
    setMcpEnabled(true);
    const res = await request(app)
      .post('/mcp')
      .set('Authorization', 'Bearer gsm_mcp_wrong_token_value_here_xxx')
      .set('Content-Type', 'application/json')
      .send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    expect(res.status).toBe(401);
  });

  it('PUT /api/mcp/config can reset token', async () => {
    setMcpEnabled(true);
    const before = ensureMcpToken();
    const res = await request(app)
      .put('/api/mcp/config')
      .set('Authorization', 'Bearer test-api-secret')
      .send({ resetToken: true, enabled: true });
    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
    expect(res.body.token).not.toBe(before);
  });

  it('persists redactSensitive (default true), domains, and supported writePolicy via GET/PUT', async () => {
    const initial = await request(app)
      .get('/api/mcp/status')
      .set('Authorization', 'Bearer test-api-secret');
    expect(initial.status).toBe(200);
    expect(initial.body.redactSensitive).toBe(true);
    expect(initial.body.domains).toEqual({
      repos: true,
      releases: true,
      snippets: true,
      localWorkspace: false,
      curationWrite: false,
    });
    expect(initial.body.writePolicy).toBe('disabled');
    expect(initial.body.supportedWritePolicies).toEqual(['disabled', 'safe_auto']);

    const updated = await request(app)
      .put('/api/mcp/config')
      .set('Authorization', 'Bearer test-api-secret')
      .send({
        redactSensitive: false,
        domains: { releases: false, curationWrite: true },
        writePolicy: 'safe_auto',
      });
    expect(updated.status).toBe(200);
    expect(updated.body.redactSensitive).toBe(false);
    expect(updated.body.domains.releases).toBe(false);
    expect(updated.body.domains.curationWrite).toBe(true);
    expect(updated.body.writePolicy).toBe('safe_auto');
    expect(updated.body.supportedWritePolicies).toEqual(['disabled', 'safe_auto']);

    const reloaded = await request(app)
      .get('/api/mcp/status')
      .set('Authorization', 'Bearer test-api-secret');
    expect(reloaded.status).toBe(200);
    expect(reloaded.body.redactSensitive).toBe(false);
    expect(reloaded.body.domains.releases).toBe(false);
    expect(reloaded.body.domains.curationWrite).toBe(true);
    expect(reloaded.body.writePolicy).toBe('safe_auto');
    expect(reloaded.body.supportedWritePolicies).toEqual(['disabled', 'safe_auto']);

    // Restore defaults for subsequent tests
    await request(app)
      .put('/api/mcp/config')
      .set('Authorization', 'Bearer test-api-secret')
      .send({
        redactSensitive: true,
        domains: { repos: true, releases: true, snippets: true, curationWrite: false },
        writePolicy: 'disabled',
      });
  });

  it('rejects unsupported writePolicy "confirm" and invalid values without mutating other fields', async () => {
    const confirmRes = await request(app)
      .put('/api/mcp/config')
      .set('Authorization', 'Bearer test-api-secret')
      .send({
        redactSensitive: false,
        domains: { curationWrite: true },
        writePolicy: 'confirm',
      });
    expect(confirmRes.status).toBe(400);
    expect(confirmRes.body.code).toBe('MCP_WRITE_POLICY_UNSUPPORTED');
    expect(confirmRes.body.supportedWritePolicies).toEqual(['disabled', 'safe_auto']);

    const invalidRes = await request(app)
      .put('/api/mcp/config')
      .set('Authorization', 'Bearer test-api-secret')
      .send({
        redactSensitive: false,
        writePolicy: 'always_allow',
      });
    expect(invalidRes.status).toBe(400);
    expect(invalidRes.body.code).toBe('MCP_WRITE_POLICY_INVALID');
    expect(invalidRes.body.supportedWritePolicies).toEqual(['disabled', 'safe_auto']);

    // Ensure neither rejected request mutated existing settings
    const afterRejected = await request(app)
      .get('/api/mcp/status')
      .set('Authorization', 'Bearer test-api-secret');
    expect(afterRejected.status).toBe(200);
    expect(afterRejected.body.redactSensitive).toBe(true);
    expect(afterRejected.body.domains.curationWrite).toBe(false);
    expect(afterRejected.body.writePolicy).toBe('disabled');
  });

  it('safely reads legacy persisted writePolicy "confirm" and allows switching to a supported policy', async () => {
    const settings = await import('../../src/mcp/settings.js');
    // Simulate historical row written to SQLite before backend rejected "confirm"
    settings.setSettingRaw(settings.MCP_SETTING_WRITE_POLICY, 'confirm');

    const status = await request(app)
      .get('/api/mcp/status')
      .set('Authorization', 'Bearer test-api-secret');
    expect(status.status).toBe(200);
    expect(status.body.writePolicy).toBe('confirm');
    expect(status.body.supportedWritePolicies).toEqual(['disabled', 'safe_auto']);

    // Direct setMcpWritePolicy guard rejects unsupported policy
    expect(() => settings.setMcpWritePolicy('confirm' as never)).toThrow(
      /Unsupported backend MCP writePolicy/,
    );

    // Updating an unrelated field does not crash or silently upgrade confirm -> safe_auto
    const unrelated = await request(app)
      .put('/api/mcp/config')
      .set('Authorization', 'Bearer test-api-secret')
      .send({ redactSensitive: false });
    expect(unrelated.status).toBe(200);
    expect(unrelated.body.writePolicy).toBe('confirm');

    // User can migrate legacy "confirm" to "disabled" or "safe_auto"
    const migrated = await request(app)
      .put('/api/mcp/config')
      .set('Authorization', 'Bearer test-api-secret')
      .send({ redactSensitive: true, writePolicy: 'disabled' });
    expect(migrated.status).toBe(200);
    expect(migrated.body.writePolicy).toBe('disabled');
  });
});

describe('MCP pure units always run', () => {
  it('generateMcpToken format (no db)', async () => {
    const { generateMcpToken, timingSafeEqualString } = await import('../../src/mcp/settings.js');
    const t = generateMcpToken();
    expect(t.startsWith('gsm_mcp_')).toBe(true);
    expect(timingSafeEqualString(t, t)).toBe(true);
    expect(timingSafeEqualString(t, t + 'x')).toBe(false);
  });

  it('redactMcpPayload masks sensitive keys, inline secrets, and URL credentials', async () => {
    const { redactMcpPayload } = await import('../../src/mcp/redact.js');
    const providerKey = ['sk', 'proj', 'abcdefghijkl', 'mnopqrstuvwx'].join('-');
    const redacted = redactMcpPayload({
      note: 'connect https://alice:s3cr3t@example.com/db with password=my-pass-123',
      notes: `upstream rejected ${providerKey}`,
      api_key: 'demo_key_value_9999',
      safe: 'normal text',
    }) as Record<string, unknown>;
    expect(String(redacted.note)).not.toContain('s3cr3t');
    expect(String(redacted.note)).not.toContain('my-pass-123');
    expect(String(redacted.notes)).not.toContain(providerKey);
    expect(redacted.api_key).not.toBe('demo_key_value_9999');
    expect(redacted.safe).toBe('normal text');
  });
});

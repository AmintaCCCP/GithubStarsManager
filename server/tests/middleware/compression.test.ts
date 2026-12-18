import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

// Isolate DB before importing app modules that call getDb()
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-compression-'));
process.env.DB_PATH = path.join(tmpDir, 'test.db');
process.env.ENCRYPTION_KEY = 'f'.repeat(64);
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
const describeIfDb = dbAvailable ? describe : describe.skip;

/** Makes a raw HTTP request with full control over Accept-Encoding headers. */
function rawHttpRequest(
  server: http.Server,
  requestPath: string,
  headers: Record<string, string> = {},
  method = 'GET',
  body?: string
): Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const { port } = server.address() as AddressInfo;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: requestPath,
        method,
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      }
    );
    req.on('error', reject);
    if (body) {
      req.write(body);
    }
    req.end();
  });
}

/** Opens an SSE request, resolves as soon as response headers arrive, then closes the stream. */
function inspectSseHeaders(
  server: http.Server,
  requestPath: string,
  headers: Record<string, string>
): Promise<{ statusCode: number; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const { port } = server.address() as AddressInfo;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: requestPath,
        method: 'GET',
        headers,
      },
      (res) => {
        const result = {
          statusCode: res.statusCode ?? 0,
          headers: res.headers,
        };
        res.destroy();
        req.destroy();
        resolve(result);
      }
    );
    req.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'ECONNRESET') return;
      reject(err);
    });
    req.end();
  });
}

describeIfDb('Express dynamic gzip compression', () => {
  let request: typeof import('supertest').default;
  let closeDb: () => void;
  let createApp: () => import('express').Express;
  let shouldCompressResponse: (
    req: import('express').Request,
    res: import('express').Response
  ) => boolean;
  let setMcpEnabled: (enabled: boolean) => void;
  let ensureMcpToken: () => string;

  beforeAll(async () => {
    const conn = await import('../../src/db/connection.js');
    const migrations = await import('../../src/db/migrations.js');
    const index = await import('../../src/index.js');
    const settings = await import('../../src/mcp/settings.js');
    const supertest = await import('supertest');

    request = supertest.default;
    closeDb = conn.closeDb;
    createApp = index.createApp;
    shouldCompressResponse = index.shouldCompressResponse;
    setMcpEnabled = settings.setMcpEnabled;
    ensureMcpToken = settings.ensureMcpToken;

    const db = conn.getDb();
    migrations.runMigrations(db);

    const insertRepo = db.prepare(
      `INSERT INTO repositories (id, name, full_name, description, html_url, stargazers_count, language, owner_login, topics, ai_summary, ai_tags)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    // Seed enough repositories so GET /api/repositories exceeds the 1,024-byte threshold
    for (let i = 1; i <= 25; i++) {
      insertRepo.run(
        i,
        `repo-${i}`,
        `acme/repo-${i}`,
        `Repository description number ${i} with enough text to ensure JSON payload compression is exercised cleanly.`,
        `https://github.com/acme/repo-${i}`,
        100 + i,
        'TypeScript',
        'acme',
        JSON.stringify(['compression', 'gzip', 'express']),
        `AI summary for repository ${i}`,
        JSON.stringify(['backend', 'performance'])
      );
    }
  });

  afterAll(() => {
    try {
      closeDb();
    } catch {
      // already closed
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('compresses JSON API responses larger than 1 KiB when Accept-Encoding: gzip is sent', async () => {
    const app = createApp();
    const res = await request(app)
      .get('/api/repositories?limit=100')
      .set('Authorization', 'Bearer test-api-secret')
      .set('Accept-Encoding', 'gzip')
      .expect(200);

    expect(res.headers['content-encoding']).toBe('gzip');
    expect(String(res.headers['vary'] ?? '').toLowerCase()).toContain('accept-encoding');
    expect(Array.isArray(res.body.repositories)).toBe(true);
    expect(res.body.repositories.length).toBe(25);
  });

  it('returns uncompressed JSON when Accept-Encoding is omitted or identity', async () => {
    const app = createApp();

    // Supertest with explicit identity
    const identityRes = await request(app)
      .get('/api/repositories?limit=100')
      .set('Authorization', 'Bearer test-api-secret')
      .set('Accept-Encoding', 'identity')
      .expect(200);
    expect(identityRes.headers['content-encoding']).toBeUndefined();
    expect(identityRes.body.repositories.length).toBe(25);

    // Raw HTTP request with Accept-Encoding omitted completely
    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const rawRes = await rawHttpRequest(server, '/api/repositories?limit=100', {
        Authorization: 'Bearer test-api-secret',
      });
      expect(rawRes.statusCode).toBe(200);
      expect(rawRes.headers['content-encoding']).toBeUndefined();
      const parsed = JSON.parse(rawRes.body.toString('utf8')) as { repositories: unknown[] };
      expect(parsed.repositories.length).toBe(25);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('skips compression when x-no-compression header is present', async () => {
    const app = createApp();
    const res = await request(app)
      .get('/api/repositories?limit=100')
      .set('Authorization', 'Bearer test-api-secret')
      .set('Accept-Encoding', 'gzip')
      .set('x-no-compression', '1')
      .expect(200);

    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.body.repositories.length).toBe(25);
  });

  it('keeps small responses below 1 KiB uncompressed', async () => {
    const app = createApp();
    const res = await request(app)
      .get('/api/health')
      .set('Accept-Encoding', 'gzip')
      .expect(200);

    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.body.status).toBe('ok');
  });

  it('preserves ETag conditional requests and CORS exposed headers', async () => {
    const app = createApp();
    const first = await request(app)
      .get('/api/repositories?limit=100')
      .set('Authorization', 'Bearer test-api-secret')
      .set('Accept-Encoding', 'gzip')
      .set('Origin', 'http://localhost:5173')
      .expect(200);

    expect(first.headers['content-encoding']).toBe('gzip');
    expect(first.headers['etag']).toBeDefined();
    expect(String(first.headers['access-control-expose-headers'] ?? '')).toContain('ETag');

    await request(app)
      .get('/api/repositories?limit=100')
      .set('Authorization', 'Bearer test-api-secret')
      .set('Accept-Encoding', 'gzip')
      .set('If-None-Match', first.headers['etag'])
      .expect(304);
  });

  it('compresses static JS and CSS assets served via mountStaticFrontend but not binary PNGs', async () => {
    const staticDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-static-gzip-'));
    const jsPayload = `export const data = ${JSON.stringify('hello-world-'.repeat(200))};\n`;
    const cssPayload = `.app-shell { color: #111; background: #fff; }\n`.repeat(80);
    // Minimal PNG header + padding > 1 KiB
    const pngPayload = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(2048, 0x42),
    ]);

    fs.writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><title>GSM</title>');
    fs.writeFileSync(path.join(staticDir, 'entry.js'), jsPayload);
    fs.writeFileSync(path.join(staticDir, 'entry.css'), cssPayload);
    fs.writeFileSync(path.join(staticDir, 'logo.png'), pngPayload);

    process.env.STATIC_DIR = staticDir;
    try {
      const app = createApp();

      const jsRes = await request(app)
        .get('/entry.js')
        .set('Accept-Encoding', 'gzip')
        .expect(200);
      expect(jsRes.headers['content-encoding']).toBe('gzip');
      expect(String(jsRes.headers['vary'] ?? '').toLowerCase()).toContain('accept-encoding');
      expect(jsRes.text).toBe(jsPayload);

      const cssRes = await request(app)
        .get('/entry.css')
        .set('Accept-Encoding', 'gzip')
        .expect(200);
      expect(cssRes.headers['content-encoding']).toBe('gzip');
      expect(String(cssRes.headers['vary'] ?? '').toLowerCase()).toContain('accept-encoding');
      expect(cssRes.text).toBe(cssPayload);

      const pngRes = await request(app)
        .get('/logo.png')
        .set('Accept-Encoding', 'gzip')
        .expect(200);
      expect(pngRes.headers['content-encoding']).toBeUndefined();
    } finally {
      delete process.env.STATIC_DIR;
      fs.rmSync(staticDir, { recursive: true, force: true });
    }
  });

  it('never compresses /mcp, /mcp/sse, /sse, or text/event-stream responses', async () => {
    setMcpEnabled(true);
    const token = ensureMcpToken();
    const app = createApp();

    // Streamable HTTP /mcp (tools/list returns a large JSON/SSE payload > 1 KiB)
    const mcpRes = await request(app)
      .post('/mcp')
      .set('Authorization', `Bearer ${token}`)
      .set('Accept', 'application/json, text/event-stream')
      .set('Accept-Encoding', 'gzip')
      .send({ jsonrpc: '2.0', method: 'tools/list', id: 1 });
    expect(mcpRes.status).toBe(200);
    expect(mcpRes.headers['content-encoding']).toBeUndefined();

    // Legacy SSE endpoints (/mcp/sse and /sse)
    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      for (const ssePath of ['/mcp/sse', '/sse']) {
        const sseRes = await inspectSseHeaders(server, ssePath, {
          Authorization: `Bearer ${token}`,
          'Accept-Encoding': 'gzip',
        });
        expect(sseRes.statusCode).toBe(200);
        expect(String(sseRes.headers['content-type'] ?? '')).toContain('text/event-stream');
        expect(sseRes.headers['content-encoding']).toBeUndefined();
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      setMcpEnabled(false);
    }
  });

  it('shouldCompressResponse skips text/event-stream and excluded streaming paths', () => {
    const makeRes = (contentType: string) =>
      ({
        getHeader: (name: string) => (name.toLowerCase() === 'content-type' ? contentType : undefined),
      }) as unknown as import('express').Response;

    const makeReq = (reqPath: string, headers: Record<string, string> = {}) =>
      ({
        path: reqPath,
        headers,
      }) as unknown as import('express').Request;

    expect(shouldCompressResponse(makeReq('/api/events'), makeRes('text/event-stream; charset=utf-8'))).toBe(false);
    expect(shouldCompressResponse(makeReq('/mcp'), makeRes('application/json'))).toBe(false);
    expect(shouldCompressResponse(makeReq('/mcp/sse'), makeRes('application/json'))).toBe(false);
    expect(shouldCompressResponse(makeReq('/sse'), makeRes('application/json'))).toBe(false);
    expect(shouldCompressResponse(makeReq('/messages'), makeRes('application/json'))).toBe(false);
    expect(
      shouldCompressResponse(makeReq('/api/repositories', { 'x-no-compression': 'true' }), makeRes('application/json'))
    ).toBe(false);
    expect(shouldCompressResponse(makeReq('/api/repositories'), makeRes('application/json'))).toBe(true);
  });
});

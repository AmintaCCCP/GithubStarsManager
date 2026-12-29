import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const mocks = vi.hoisted(() => ({
  proxyRequest: vi.fn(),
  getCachedGitHubToken: vi.fn(),
  getCachedProxyConfig: vi.fn(),
}));

vi.mock('../../src/config.js', () => ({
  config: {
    encryptionKey: 'test-encryption-key',
  },
}));

vi.mock('../../src/db/connection.js', () => ({
  getDb: () => ({}),
}));

vi.mock('../../src/services/proxyConfigCache.js', () => ({
  getCachedGitHubToken: mocks.getCachedGitHubToken,
  getCachedProxyConfig: mocks.getCachedProxyConfig,
  getCachedAiConfig: vi.fn(),
  getCachedWebDavConfig: vi.fn(),
}));

vi.mock('../../src/services/proxyService.js', () => ({
  proxyRequest: mocks.proxyRequest,
  validateUrl: vi.fn(() => true),
  isPrivateOrLoopback: vi.fn(() => false),
  clearSocksProxyAgents: vi.fn(),
}));

import proxyRouter from '../../src/routes/proxy.js';

async function sendRequest(
  app: express.Express,
  method: string,
  path: string,
  headers: Record<string, string> = {},
  jsonBody?: Record<string, unknown>,
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const payload = jsonBody ? JSON.stringify(jsonBody) : '';

  try {
    return await new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path,
          method,
          headers: {
            ...headers,
            ...(payload ? { 'Content-Length': String(Buffer.byteLength(payload)) } : {}),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks).toString('utf8'),
            });
          });
        },
      );
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('GitHub proxy route header relay for Watch Inbox', () => {
  const app = express();
  app.use(express.json());
  app.use(proxyRouter);

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCachedGitHubToken.mockReturnValue({ status: 'ok', token: 'ghp_server_token' });
    mocks.getCachedProxyConfig.mockReturnValue(null);
  });

  it('forwards If-Modified-Since and relays Last-Modified, X-Poll-Interval, X-OAuth-Scopes on 304', async () => {
    mocks.proxyRequest.mockResolvedValueOnce({
      status: 304,
      headers: {
        'last-modified': 'Mon, 28 Dec 2026 10:00:00 GMT',
        'x-poll-interval': '90',
        'x-oauth-scopes': 'notifications, read:user',
        'x-ratelimit-remaining': '4995',
      },
      data: '',
    });

    const res = await sendRequest(
      app,
      'POST',
      '/api/proxy/github/notifications?all=false',
      { 'Content-Type': 'application/json' },
      {
        method: 'GET',
        headers: { 'If-Modified-Since': 'Mon, 28 Dec 2026 09:50:00 GMT' },
      },
    );

    expect(res.status).toBe(304);
    expect(res.headers['last-modified']).toBe('Mon, 28 Dec 2026 10:00:00 GMT');
    expect(res.headers['x-poll-interval']).toBe('90');
    expect(res.headers['x-oauth-scopes']).toBe('notifications, read:user');

    expect(mocks.proxyRequest).toHaveBeenCalledOnce();
    const callArg = mocks.proxyRequest.mock.calls[0][0];
    expect(callArg.headers['If-Modified-Since']).toBe('Mon, 28 Dec 2026 09:50:00 GMT');
  });

  it('returns empty body cleanly on 205 Reset Content for mark notification read', async () => {
    mocks.proxyRequest.mockResolvedValueOnce({
      status: 205,
      headers: {
        'x-oauth-scopes': 'notifications',
      },
      data: '',
    });

    const res = await sendRequest(app, 'POST', '/api/proxy/github/notifications/threads/12345', {
      'Content-Type': 'application/json',
    });
    expect(res.status).toBe(205);
    expect(res.body).toBe('');
    expect(res.headers['x-oauth-scopes']).toBe('notifications');
  });
});

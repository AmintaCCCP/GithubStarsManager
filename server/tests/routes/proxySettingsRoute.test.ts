import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const clearSocksProxyAgentsMock = vi.fn();
const storedSettings = new Map<string, string>();

vi.mock('../../src/db/connection.js', () => ({
  getDb: () => ({
    prepare: (sql: string) => ({
      get: (key: string) => {
        if (sql.includes('FROM settings')) {
          const value = storedSettings.get(key);
          return value !== undefined ? { value } : undefined;
        }
        return undefined;
      },
      run: (key: string, value: string) => {
        storedSettings.set(key, value);
        return { changes: 1 };
      },
    }),
  }),
}));

vi.mock('../../src/config.js', () => ({
  config: { encryptionKey: 'test-key' },
}));

vi.mock('../../src/services/crypto.js', () => ({
  encrypt: (value: string) => `enc:${value}`,
  decrypt: (value: string) => value,
}));

vi.mock('../../src/services/proxyService.js', () => ({
  proxyRequest: vi.fn(),
  validateUrl: vi.fn(),
  isPrivateOrLoopback: vi.fn(),
  clearSocksProxyAgents: clearSocksProxyAgentsMock,
}));

const { default: proxyRouter } = await import('../../src/routes/proxy.js');

const createTestApp = () => {
  const app = express();
  app.use(express.json());
  app.use(proxyRouter);
  return app;
};

describe('PUT /api/settings/proxy', () => {
  beforeEach(() => {
    storedSettings.clear();
    clearSocksProxyAgentsMock.mockReset();
  });

  it('persists updated proxy settings and clears cached SOCKS5 agents', async () => {
    const app = createTestApp();

    const res = await request(app)
      .put('/api/settings/proxy')
      .send({
        enabled: true,
        type: 'socks5',
        host: '127.0.0.1',
        port: 1080,
        username: 'proxy-user',
      })
      .expect(200);

    expect(res.body).toEqual({ success: true });
    expect(clearSocksProxyAgentsMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(storedSettings.get('proxy_config') ?? '{}')).toMatchObject({
      enabled: true,
      type: 'socks5',
      host: '127.0.0.1',
      port: 1080,
      username: 'proxy-user',
    });
  });
});

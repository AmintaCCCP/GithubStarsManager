import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

const getDbMock = vi.fn();

vi.mock('../../src/db/connection.js', () => ({
  getDb: () => getDbMock(),
}));
vi.mock('../../src/config.js', () => ({ config: { encryptionKey: 'test-key' } }));
vi.mock('../../src/services/crypto.js', () => ({
  encrypt: (value: string) => `encrypted:${value}`,
  decrypt: (value: string) => value,
}));
vi.mock('../../src/services/logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    errorFromError: vi.fn(),
  },
}));

const { default: proxyRouter } = await import('../../src/routes/proxy.js');

/**
 * Create an in-memory settings database stub for the route test.
 */
function createSettingsDb() {
  const values = new Map<string, string | null>();
  const statement = {
    run: (key: string, value: string | null) => {
      values.set(key, value);
      return { changes: 1 };
    },
    get: (key: string) => {
      const value = values.get(key);
      return value === undefined ? undefined : { value };
    },
  };
  const db = {
    prepare: () => statement,
    transaction: (fn: () => void) => fn,
  };
  getDbMock.mockReturnValue(db);
  return values;
}

/**
 * Build an Express app containing the proxy routes under test.
 */
const createTestApp = () => {
  const app = express();
  app.use(express.json());
  app.use(proxyRouter);
  return app;
};

describe('RPC download host/port hardening', () => {
  it('PUT /api/settings/rpc-download rejects a host that could alter the jsonrpc URL structure', async () => {
    createSettingsDb();
    const app = createTestApp();

    for (const host of ['1.2.3.4/#x', 'a%2fb', 'user@host', 'nas ?q', 'a\\b']) {
      const res = await request(app).put('/api/settings/rpc-download').send({
        enabled: true,
        host,
        port: 6800,
        secret: 'token',
      });
      expect(res.status, `host=${host}`).toBe(400);
      expect(res.body.code).toBe('INVALID_RPC_TARGET');
    }

    // 非整数端口同样拒绝
    const res = await request(app).put('/api/settings/rpc-download').send({
      enabled: true,
      host: '192.168.1.5',
      port: '6800/evil',
      secret: 'token',
    });
    expect(res.status).toBe(400);
  });

  it('PUT /api/settings/rpc-download keeps legitimate intranet targets and empty host behavior', async () => {
    const values = createSettingsDb();
    const app = createTestApp();

    const res = await request(app).put('/api/settings/rpc-download').send({
      enabled: true,
      host: '192.168.1.5',
      port: 6800,
      secret: 'token',
    });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    const stored = JSON.parse(values.get('rpc_download_config') ?? '{}');
    expect(stored.host).toBe('192.168.1.5');
    expect(stored.port).toBe(6800);

    // 未配置时的空 host 保存行为保持不变
    const emptyRes = await request(app).put('/api/settings/rpc-download').send({
      enabled: false,
      host: '',
      port: '',
    });
    expect(emptyRes.status).toBe(200);
  });

  it('POST /api/settings/rpc-download/test rejects a forged host before any network call', async () => {
    createSettingsDb();
    const app = createTestApp();

    const res = await request(app).post('/api/settings/rpc-download/test').send({
      host: '1.2.3.4/#x',
      port: 6800,
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_RPC_TARGET');
  });

  it('PUT /api/settings/rpc-download rejects non-string host values that would bypass validation', async () => {
    createSettingsDb();
    const app = createTestApp();

    // 数字 0 等假值曾因 `host &&` 短路绕过校验
    const res = await request(app).put('/api/settings/rpc-download').send({
      enabled: true,
      host: 0,
      port: 6800,
      secret: 'token',
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_RPC_TARGET');
  });

  it('GET /api/download/rpc fail-closes on stored configs saved before the validation existed', async () => {
    const values = createSettingsDb();
    values.set(
      'rpc_download_config',
      JSON.stringify({ enabled: true, host: '127.0.0.1/#x', port: 6800 }),
    );
    const app = createTestApp();

    const res = await request(app).post('/api/download/rpc').send({
      url: 'https://example.com/file.zip',
    });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toContain('not configured');
  });

  it('POST /api/settings/rpc-download/test accepts a legitimate intranet host shape', async () => {
    createSettingsDb();
    const app = createTestApp();

    // 合法形态放行（不真正联网，只验证没有被 400 拦截：连接失败走 success:false 路径）
    const res = await request(app).post('/api/settings/rpc-download/test').send({
      host: '127.0.0.1',
      port: 9,
    });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(false); // 9 端口无服务，连接失败
  });

  it('POST /api/settings/rpc-download/test accepts bare IPv6 and brackets it into a valid URL', async () => {
    createSettingsDb();
    const app = createTestApp();
    // mock fetch 并断言完整 URL：裸 IPv6 必须被补上方括号才是合法 URL
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ result: { version: 'test' } }),
    } as Response);

    try {
      const res = await request(app).post('/api/settings/rpc-download/test').send({
        host: '::1',
        port: 9,
      });
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(fetchMock).toHaveBeenCalledWith(
        'http://[::1]:9/jsonrpc',
        expect.objectContaining({ method: 'POST' }),
      );
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('POST /api/settings/rpc-download/test reuses stored secret when normalized (host, port) matches', async () => {
    const values = createSettingsDb();
    values.set(
      'rpc_download_config',
      JSON.stringify({
        enabled: true,
        host: '::1',
        port: 6800,
        secret_encrypted: 'aria2-stored-secret',
      }),
    );
    const app = createTestApp();
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ result: { version: '1.37.0' } }),
    } as Response);

    try {
      // Bracketed IPv6 + string port should match bare IPv6 + numeric port
      const ipv6Res = await request(app).post('/api/settings/rpc-download/test').send({
        host: '[::1]',
        port: '6800',
      });
      expect(ipv6Res.status).toBe(200);
      expect(ipv6Res.body.success).toBe(true);
      const ipv6Body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body ?? '{}'));
      expect(ipv6Body.params).toEqual(['token:aria2-stored-secret']);

      // Hostname case-insensitivity + string port should also match
      values.set(
        'rpc_download_config',
        JSON.stringify({
          enabled: true,
          host: 'nas.local',
          port: 6800,
          secret_encrypted: 'aria2-stored-secret',
        }),
      );
      const caseRes = await request(app).post('/api/settings/rpc-download/test').send({
        host: 'NAS.LOCAL',
        port: '6800',
      });
      expect(caseRes.status).toBe(200);
      expect(caseRes.body.success).toBe(true);
      const caseBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body ?? '{}'));
      expect(caseBody.params).toEqual(['token:aria2-stored-secret']);
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('POST /api/settings/rpc-download/test does NOT send stored secret when host or port changes', async () => {
    const values = createSettingsDb();
    values.set(
      'rpc_download_config',
      JSON.stringify({
        enabled: true,
        host: '192.168.1.5',
        port: 6800,
        secret_encrypted: 'aria2-stored-secret',
      }),
    );
    const app = createTestApp();
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ result: { version: '1.37.0' } }),
    } as Response);

    try {
      // Different host
      const hostChangeRes = await request(app).post('/api/settings/rpc-download/test').send({
        host: '192.168.1.99',
        port: 6800,
      });
      expect(hostChangeRes.status).toBe(200);
      const hostChangeBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body ?? '{}'));
      expect(hostChangeBody.params).toEqual([]);

      // Different port
      const portChangeRes = await request(app).post('/api/settings/rpc-download/test').send({
        host: '192.168.1.5',
        port: 6801,
      });
      expect(portChangeRes.status).toBe(200);
      const portChangeBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body ?? '{}'));
      expect(portChangeBody.params).toEqual([]);
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('PUT /api/settings/rpc-download retains secret only when target is unchanged and clears it when host or port changes', async () => {
    const values = createSettingsDb();
    const app = createTestApp();

    // Initial save with secret
    await request(app)
      .put('/api/settings/rpc-download')
      .send({ enabled: true, host: 'nas.local', port: 6800, secret: 'initial-rpc-secret' })
      .expect(200);
    expect(JSON.parse(values.get('rpc_download_config') ?? '{}').secret_encrypted).toBe(
      'encrypted:initial-rpc-secret',
    );

    // Same normalized target without secret -> retains secret_encrypted
    await request(app)
      .put('/api/settings/rpc-download')
      .send({ enabled: false, host: 'NAS.LOCAL', port: '6800' })
      .expect(200);
    expect(JSON.parse(values.get('rpc_download_config') ?? '{}').secret_encrypted).toBe(
      'encrypted:initial-rpc-secret',
    );

    // Host changes without secret -> clears secret_encrypted
    await request(app)
      .put('/api/settings/rpc-download')
      .send({ enabled: true, host: 'other.local', port: 6800 })
      .expect(200);
    expect(JSON.parse(values.get('rpc_download_config') ?? '{}').secret_encrypted).toBeUndefined();

    // Save again with secret, then change port without secret -> clears secret_encrypted
    await request(app)
      .put('/api/settings/rpc-download')
      .send({ enabled: true, host: '::1', port: 6800, secret: 'ipv6-rpc-secret' })
      .expect(200);
    await request(app)
      .put('/api/settings/rpc-download')
      .send({ enabled: true, host: '[::1]', port: 6800 })
      .expect(200);
    expect(JSON.parse(values.get('rpc_download_config') ?? '{}').secret_encrypted).toBe(
      'encrypted:ipv6-rpc-secret',
    );

    await request(app)
      .put('/api/settings/rpc-download')
      .send({ enabled: true, host: '[::1]', port: 6801 })
      .expect(200);
    expect(JSON.parse(values.get('rpc_download_config') ?? '{}').secret_encrypted).toBeUndefined();
  });
});

describe('POST /api/download/rpc filename sanitization', () => {
  it('rejects path traversal and non-string filenames with HTTP 400 before calling aria2', async () => {
    const values = createSettingsDb();
    values.set(
      'rpc_download_config',
      JSON.stringify({ enabled: true, host: '127.0.0.1', port: 6800 }),
    );
    const app = createTestApp();
    const fetchMock = vi.spyOn(globalThis, 'fetch');

    try {
      for (const badFilename of [
        '../../canary-marker.txt',
        '..\\a.bin',
        'dir/../secret.txt',
        { nested: true },
        ['a.zip'],
      ]) {
        const res = await request(app).post('/api/download/rpc').send({
          url: 'https://github.com/owner/repo/releases/download/v1.0.0/app.zip',
          filename: badFilename,
        });
        expect(res.status, `filename=${JSON.stringify(badFilename)}`).toBe(400);
        expect(res.body.success).toBe(false);
      }
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('sanitizes slashes and control characters in filename into a safe single-segment out option', async () => {
    const values = createSettingsDb();
    values.set(
      'rpc_download_config',
      JSON.stringify({ enabled: true, host: '127.0.0.1', port: 6800 }),
    );
    const app = createTestApp();
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ id: '1', jsonrpc: '2.0', result: 'gid-safe' }),
    } as Response);

    try {
      const res = await request(app).post('/api/download/rpc').send({
        url: 'https://github.com/owner/repo/zipball/packages/app/v1.0.0',
        filename: 'Source code (packages/app/v1.0.0.zip)',
      });
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body ?? '{}'));
      expect(body.params[1]).toEqual({ out: 'Source code (packages_app_v1.0.0.zip)' });
      expect(body.params[1].out).not.toContain('/');
      expect(body.params[1].out).not.toContain('\\');
    } finally {
      fetchMock.mockRestore();
    }
  });
});

describe('aria2 RPC response parsing and exception classification consistency', () => {
  async function getLoggerMocks() {
    const mod = await import('../../src/services/logger.js');
    return mod.logger as unknown as {
      info: ReturnType<typeof vi.fn>;
      warn: ReturnType<typeof vi.fn>;
      errorFromError: ReturnType<typeof vi.fn>;
    };
  }

  function setupConfiguredRpc() {
    const values = createSettingsDb();
    values.set(
      'rpc_download_config',
      JSON.stringify({ enabled: true, host: '127.0.0.1', port: 6800, secret_encrypted: 'sec' }),
    );
    return createTestApp();
  }

  it('handles non-2xx non-JSON responses consistently without emitting errorDetail', async () => {
    const app = setupConfiguredRpc();
    const loggerMocks = await getLoggerMocks();
    loggerMocks.warn.mockClear();

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        ({
          ok: false,
          status: 502,
          json: async () => {
            throw new SyntaxError('Unexpected token < in JSON');
          },
        }) as unknown as Response,
    );

    try {
      const testRes = await request(app)
        .post('/api/settings/rpc-download/test')
        .send({ host: '127.0.0.1', port: 6800 })
        .expect(200);

      const dlRes = await request(app)
        .post('/api/download/rpc')
        .send({ url: 'https://example.com/file.zip' })
        .expect(200);

      const expected = {
        success: false,
        error: 'aria2 returned HTTP 502',
        errorCode: 'aria2_http_error',
        target: '127.0.0.1:6800',
        httpStatus: 502,
      };
      expect(testRes.body).toEqual(expected);
      expect(dlRes.body).toEqual(expected);
      expect('errorDetail' in testRes.body).toBe(false);
      expect('errorDetail' in dlRes.body).toBe(false);

      expect(loggerMocks.warn).toHaveBeenCalledWith('rpc.test', 'aria2 returned HTTP 502');
      expect(loggerMocks.warn).toHaveBeenCalledWith('rpc.download', 'aria2 returned HTTP 502');
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('classifies non-2xx JSON-RPC auth errors consistently', async () => {
    const app = setupConfiguredRpc();
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        ({
          ok: false,
          status: 400,
          json: async () => ({ error: { message: 'Unauthorized' } }),
        }) as unknown as Response,
    );

    try {
      const testRes = await request(app)
        .post('/api/settings/rpc-download/test')
        .send({ host: '127.0.0.1', port: 6800 })
        .expect(200);

      const dlRes = await request(app)
        .post('/api/download/rpc')
        .send({ url: 'https://example.com/file.zip' })
        .expect(200);

      const expected = {
        success: false,
        error: 'Unauthorized',
        errorCode: 'auth_failed',
        errorDetail: 'Unauthorized',
        target: '127.0.0.1:6800',
        httpStatus: 400,
      };
      expect(testRes.body).toEqual(expected);
      expect(dlRes.body).toEqual(expected);
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('classifies 200 OK with data.error consistently and omits errorDetail when message is empty', async () => {
    const app = setupConfiguredRpc();
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        ({
          ok: true,
          status: 200,
          json: async () => ({ error: { code: 1 } }),
        }) as unknown as Response,
    );

    try {
      const testRes = await request(app)
        .post('/api/settings/rpc-download/test')
        .send({ host: '127.0.0.1', port: 6800 })
        .expect(200);

      const dlRes = await request(app)
        .post('/api/download/rpc')
        .send({ url: 'https://example.com/file.zip' })
        .expect(200);

      const expected = {
        success: false,
        error: 'RPC error',
        errorCode: 'aria2_rpc_error',
        target: '127.0.0.1:6800',
      };
      expect(testRes.body).toEqual(expected);
      expect(dlRes.body).toEqual(expected);
      expect('errorDetail' in testRes.body).toBe(false);
      expect('errorDetail' in dlRes.body).toBe(false);
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('classifies AbortError timeouts and preserves route-specific logger tags and metadata', async () => {
    const app = setupConfiguredRpc();
    const loggerMocks = await getLoggerMocks();
    loggerMocks.errorFromError.mockClear();

    const abortErr = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockRejectedValue(abortErr);

    try {
      const testRes = await request(app)
        .post('/api/settings/rpc-download/test')
        .send({ host: '127.0.0.1', port: 6800 })
        .expect(200);

      const dlRes = await request(app)
        .post('/api/download/rpc')
        .send({ url: 'https://example.com/file.zip' })
        .expect(200);

      const expected = {
        success: false,
        error: 'Connection timeout (127.0.0.1:6800)',
        errorCode: 'timeout',
        errorDetail: 'The operation was aborted',
        target: '127.0.0.1:6800',
      };
      expect(testRes.body).toEqual(expected);
      expect(dlRes.body).toEqual(expected);

      expect(loggerMocks.errorFromError).toHaveBeenNthCalledWith(
        1,
        'rpc.test',
        'Test connection failed: Connection timeout (127.0.0.1:6800)',
        abortErr,
        { host: '127.0.0.1', port: 6800 },
      );
      expect(loggerMocks.errorFromError).toHaveBeenNthCalledWith(
        2,
        'rpc.download',
        'Download failed: Connection timeout (127.0.0.1:6800)',
        abortErr,
      );
      expect(loggerMocks.errorFromError.mock.calls[1]).toHaveLength(3);
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('classifies ECONNREFUSED errors as service_unreachable on both routes', async () => {
    const app = setupConfiguredRpc();
    const connErr = new Error('connect ECONNREFUSED 127.0.0.1:6800');
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockRejectedValue(connErr);

    try {
      const testRes = await request(app)
        .post('/api/settings/rpc-download/test')
        .send({ host: '127.0.0.1', port: 6800 })
        .expect(200);

      const dlRes = await request(app)
        .post('/api/download/rpc')
        .send({ url: 'https://example.com/file.zip' })
        .expect(200);

      const expected = {
        success: false,
        error: 'RPC service not running',
        errorCode: 'service_unreachable',
        errorDetail: 'connect ECONNREFUSED 127.0.0.1:6800',
        target: '127.0.0.1:6800',
      };
      expect(testRes.body).toEqual(expected);
      expect(dlRes.body).toEqual(expected);
    } finally {
      fetchMock.mockRestore();
    }
  });
});

import { describe, it, expect, afterAll } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import axios from 'axios';
import {
  validateUrl,
  isPrivateOrLoopback,
  proxyRequest,
  destroyProxyAgents,
} from '../../src/services/proxyService.js';

describe('validateUrl', () => {
  describe('protocol checks (both modes)', () => {
    it('accepts http and https', () => {
      expect(() => validateUrl('https://api.openai.com/v1/chat/completions')).not.toThrow();
      expect(() => validateUrl('http://example.com/api')).not.toThrow();
    });

    it('rejects non-http(s) protocols', () => {
      expect(() => validateUrl('file:///etc/passwd')).toThrow(/unsupported protocol/);
      expect(() => validateUrl('gopher://example.com')).toThrow(/unsupported protocol/);
      expect(() => validateUrl('ftp://example.com/x')).toThrow(/unsupported protocol/);
    });

    it('always rejects URLs with embedded credentials', () => {
      expect(() => validateUrl('https://user:pass@example.com/x')).toThrow(
        /credentials is not allowed/,
      );
      // Even in lenient mode credentials must never pass through
      expect(() =>
        validateUrl('http://user:pass@192.168.1.10:11434/x', { allowPrivate: true }),
      ).toThrow(/credentials is not allowed/);
    });
  });

  describe('strict mode (default) blocks loopback + private', () => {
    it('blocks localhost / loopback', () => {
      expect(() => validateUrl('http://localhost:11434/v1/chat/completions')).toThrow(
        /hostname 'localhost' is not allowed/,
      );
      expect(() => validateUrl('http://127.0.0.1:11434/v1/chat/completions')).toThrow(
        /hostname '127.0.0.1' is not allowed/,
      );
      expect(() => validateUrl('http://[::1]:11434/x')).toThrow(/hostname '::1' is not allowed/);
    });

    it('blocks private network ranges', () => {
      expect(() => validateUrl('http://10.10.16.13/v1/chat/completions')).toThrow(
        /private IP '10.10.16.13' is not allowed/,
      );
      expect(() => validateUrl('http://172.16.0.5/x')).toThrow(/private IP/);
      expect(() => validateUrl('http://172.31.255.255/x')).toThrow(/private IP/);
      expect(() => validateUrl('http://192.168.1.10:11434/v1/chat/completions')).toThrow(
        /private IP '192.168.1.10' is not allowed/,
      );
    });

    it('blocks the cloud metadata IMDS address', () => {
      expect(() => validateUrl('http://169.254.169.254/latest/meta-data/')).toThrow(
        /hostname '169.254.169.254' is not allowed/,
      );
    });

    it('blocks IPv4-mapped IPv6 forms (e.g. [::ffff:169.254.169.254])', () => {
      expect(() => validateUrl('http://[::ffff:169.254.169.254]/x')).toThrow(/is not allowed/);
      expect(() => validateUrl('http://[::ffff:127.0.0.1]/x')).toThrow(/is not allowed/);
      expect(() => validateUrl('http://[::ffff:192.168.1.10]/x')).toThrow(/private IP/);
    });

    it('blocks trailing-dot SSRF bypasses', () => {
      expect(() => validateUrl('http://localhost./x')).toThrow(
        /hostname 'localhost' is not allowed/,
      );
      expect(() => validateUrl('http://127.0.0.1./x')).toThrow(
        /hostname '127.0.0.1' is not allowed/,
      );
      expect(() => validateUrl('http://169.254.169.254./x')).toThrow(
        /hostname '169.254.169.254' is not allowed/,
      );
    });

    it('blocks IPv6 private/local ranges', () => {
      expect(() => validateUrl('http://[fd00::1]/x')).toThrow(/private IPv6 address/);
      expect(() => validateUrl('http://[fe80::1]/x')).toThrow(/private IPv6 address/);
      expect(() => validateUrl('http://[fc00::1]/x')).toThrow(/private IPv6 address/);
      expect(() => validateUrl('http://[ff02::1]/x')).toThrow(/private IPv6 address/);
    });

    it('blocks LAN hostnames in strict mode', () => {
      expect(() => validateUrl('http://nas.home/x')).toThrow(
        /LAN hostname 'nas.home' is not allowed/,
      );
      expect(() => validateUrl('http://ollama.local/x')).toThrow(
        /LAN hostname 'ollama.local' is not allowed/,
      );
    });

    it('still allows public IPv6 addresses in strict mode', () => {
      expect(() => validateUrl('http://[2001:db8::1]/x')).not.toThrow();
    });
  });

  describe('lenient mode (allowPrivate) for user-owned configs', () => {
    it('allows localhost / loopback', () => {
      expect(() =>
        validateUrl('http://localhost:11434/v1/chat/completions', { allowPrivate: true }),
      ).not.toThrow();
      expect(() =>
        validateUrl('http://127.0.0.1:11434/v1/chat/completions', { allowPrivate: true }),
      ).not.toThrow();
    });

    it('allows private network ranges and LAN hostnames (fixes #244 local AI / NAS)', () => {
      expect(() =>
        validateUrl('http://10.10.16.13/v1/chat/completions', { allowPrivate: true }),
      ).not.toThrow();
      expect(() =>
        validateUrl('http://192.168.1.10:11434/v1/chat/completions', { allowPrivate: true }),
      ).not.toThrow();
      expect(() => validateUrl('http://172.16.0.5/x', { allowPrivate: true })).not.toThrow();
      expect(() => validateUrl('http://nas.home/x', { allowPrivate: true })).not.toThrow();
    });

    it('STILL blocks the cloud metadata IMDS address even when lenient', () => {
      expect(() =>
        validateUrl('http://169.254.169.254/latest/meta-data/', { allowPrivate: true }),
      ).toThrow(/protected address/);
    });

    it('STILL blocks IPv4-mapped IPv6 IMDS even when lenient', () => {
      expect(() =>
        validateUrl('http://[::ffff:169.254.169.254]/x', { allowPrivate: true }),
      ).toThrow(/protected address/);
    });
  });

  describe('isPrivateOrLoopback', () => {
    it('detects loopback and private ranges', () => {
      expect(isPrivateOrLoopback('localhost')).toBe(true);
      expect(isPrivateOrLoopback('127.0.0.1')).toBe(true);
      expect(isPrivateOrLoopback('::1')).toBe(true);
      expect(isPrivateOrLoopback('10.10.16.13')).toBe(true);
      expect(isPrivateOrLoopback('192.168.0.5')).toBe(true);
      expect(isPrivateOrLoopback('172.20.1.1')).toBe(true);
    });

    it('detects tailing-dot and IPv4-mapped bypass forms', () => {
      expect(isPrivateOrLoopback('localhost.')).toBe(true);
      expect(isPrivateOrLoopback('127.0.0.1.')).toBe(true);
      expect(isPrivateOrLoopback('[::ffff:127.0.0.1]')).toBe(true);
      expect(isPrivateOrLoopback('[::ffff:192.168.1.10]')).toBe(true);
    });

    it('detects IPv6 private/local ranges', () => {
      expect(isPrivateOrLoopback('fd00::1')).toBe(true);
      expect(isPrivateOrLoopback('fe80::1')).toBe(true);
      expect(isPrivateOrLoopback('fc00::1')).toBe(true);
      expect(isPrivateOrLoopback('ff02::1')).toBe(true);
    });

    it('detects LAN hostnames', () => {
      expect(isPrivateOrLoopback('ollama.local')).toBe(true);
      expect(isPrivateOrLoopback('my-pc.lan')).toBe(true);
      expect(isPrivateOrLoopback('nas.home')).toBe(true);
      expect(isPrivateOrLoopback('server.internal')).toBe(true);
    });

    it('returns false for public hosts', () => {
      expect(isPrivateOrLoopback('api.openai.com')).toBe(false);
      expect(isPrivateOrLoopback('8.8.8.8')).toBe(false);
      expect(isPrivateOrLoopback('2001:db8::1')).toBe(false);
    });
  });
});

interface LocalTestServer {
  server: http.Server;
  port: number;
  close: () => Promise<void>;
}

async function startLocalServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<LocalTestServer> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  return {
    server,
    port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

describe('proxyRequest redirect credential stripping', () => {
  afterAll(() => {
    destroyProxyAgents();
  });

  it('strips API key and credential headers on cross-origin 307 redirects while preserving non-credential headers', async () => {
    let originBHeaders: http.IncomingHttpHeaders | undefined;
    let originBMethod: string | undefined;
    let originBUrl: string | undefined;

    const serverB = await startLocalServer((req, res) => {
      originBHeaders = { ...req.headers };
      originBMethod = req.method;
      originBUrl = req.url;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });

    const serverA = await startLocalServer((req, res) => {
      res.writeHead(307, {
        Location: `http://127.0.0.1:${serverB.port}${req.url ?? '/v1/messages'}`,
      });
      res.end();
    });

    try {
      const result = await proxyRequest({
        url: `http://127.0.0.1:${serverA.port}/v1/messages`,
        method: 'POST',
        headers: {
          'x-api-key': 'dummy-claude-key',
          'api-key': 'dummy-azure-key',
          'x-goog-api-key': 'dummy-google-key',
          authorization: 'Bearer dummy-bearer',
          cookie: 'session=dummy',
          'proxy-authorization': 'Basic ZHVtbXk=',
          'anthropic-version': '2023-06-01',
          'x-custom-trace': 'trace-123',
        },
        body: { model: 'claude-test', messages: [] },
        allowPrivate: true,
      });

      expect(result.status).toBe(200);
      expect(originBMethod).toBe('POST');
      expect(originBUrl).toBe('/v1/messages');
      expect(originBHeaders?.['x-api-key']).toBeUndefined();
      expect(originBHeaders?.['api-key']).toBeUndefined();
      expect(originBHeaders?.['x-goog-api-key']).toBeUndefined();
      expect(originBHeaders?.authorization).toBeUndefined();
      expect(originBHeaders?.cookie).toBeUndefined();
      expect(originBHeaders?.['proxy-authorization']).toBeUndefined();
      expect(originBHeaders?.['anthropic-version']).toBe('2023-06-01');
      expect(originBHeaders?.['x-custom-trace']).toBe('trace-123');
    } finally {
      await serverA.close();
      await serverB.close();
    }
  });

  it('strips mixed-case API key and credential headers on cross-origin 302 redirects', async () => {
    let originBHeaders: http.IncomingHttpHeaders | undefined;
    let originBMethod: string | undefined;

    const serverB = await startLocalServer((req, res) => {
      originBHeaders = { ...req.headers };
      originBMethod = req.method;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });

    const serverA = await startLocalServer((req, res) => {
      res.writeHead(302, {
        Location: `http://127.0.0.1:${serverB.port}${req.url ?? '/v1/messages'}`,
      });
      res.end();
    });

    try {
      const result = await proxyRequest({
        url: `http://127.0.0.1:${serverA.port}/v1/messages`,
        method: 'POST',
        headers: {
          'X-API-Key': 'dummy-mixed-case-claude-key',
          'API-Key': 'dummy-mixed-case-api-key',
          'X-Goog-Api-Key': 'dummy-mixed-case-goog-key',
          Authorization: 'Bearer dummy-bearer',
          Cookie: 'session=dummy',
          'Proxy-Authorization': 'Basic ZHVtbXk=',
          'X-Keep-Me': 'still-here',
        },
        body: { ping: true },
        allowPrivate: true,
      });

      expect(result.status).toBe(200);
      expect(originBMethod).toBe('GET');
      expect(originBHeaders?.['x-api-key']).toBeUndefined();
      expect(originBHeaders?.['api-key']).toBeUndefined();
      expect(originBHeaders?.['x-goog-api-key']).toBeUndefined();
      expect(originBHeaders?.authorization).toBeUndefined();
      expect(originBHeaders?.cookie).toBeUndefined();
      expect(originBHeaders?.['proxy-authorization']).toBeUndefined();
      expect(originBHeaders?.['x-keep-me']).toBe('still-here');
    } finally {
      await serverA.close();
      await serverB.close();
    }
  });

  it('preserves x-api-key on same-origin redirects', async () => {
    let finalHeaders: http.IncomingHttpHeaders | undefined;
    let finalUrl: string | undefined;

    const server = await startLocalServer((req, res) => {
      if (req.url === '/v1/messages') {
        res.writeHead(307, { Location: '/v2/messages' });
        res.end();
        return;
      }
      finalHeaders = { ...req.headers };
      finalUrl = req.url;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });

    try {
      const result = await proxyRequest({
        url: `http://127.0.0.1:${server.port}/v1/messages`,
        method: 'POST',
        headers: {
          'x-api-key': 'dummy-same-origin-key',
          'anthropic-version': '2023-06-01',
        },
        body: { ping: true },
        allowPrivate: true,
      });

      expect(result.status).toBe(200);
      expect(finalUrl).toBe('/v2/messages');
      expect(finalHeaders?.['x-api-key']).toBe('dummy-same-origin-key');
      expect(finalHeaders?.['anthropic-version']).toBe('2023-06-01');
    } finally {
      await server.close();
    }
  });

  it('never re-attaches stripped credentials on multi-hop redirects returning to the original origin', async () => {
    let originAReceivedCount = 0;
    let originASecondHopHeaders: http.IncomingHttpHeaders | undefined;
    let serverAPort = 0;

    const serverB = await startLocalServer((_req, res) => {
      res.writeHead(307, {
        Location: `http://127.0.0.1:${serverAPort}/final`,
      });
      res.end();
    });

    const serverA = await startLocalServer((req, res) => {
      originAReceivedCount += 1;
      if (req.url === '/start') {
        res.writeHead(307, {
          Location: `http://127.0.0.1:${serverB.port}/bounce`,
        });
        res.end();
        return;
      }
      originASecondHopHeaders = { ...req.headers };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    serverAPort = serverA.port;

    try {
      const result = await proxyRequest({
        url: `http://127.0.0.1:${serverA.port}/start`,
        method: 'POST',
        headers: {
          'X-API-Key': 'dummy-multihop-key',
          'api-key': 'dummy-multihop-api-key',
          'x-goog-api-key': 'dummy-multihop-goog-key',
          Authorization: 'Bearer dummy-multihop-token',
          'x-trace': 'kept',
        },
        body: { ping: true },
        allowPrivate: true,
      });

      expect(result.status).toBe(200);
      expect(originAReceivedCount).toBe(2);
      expect(originASecondHopHeaders?.['x-api-key']).toBeUndefined();
      expect(originASecondHopHeaders?.['api-key']).toBeUndefined();
      expect(originASecondHopHeaders?.['x-goog-api-key']).toBeUndefined();
      expect(originASecondHopHeaders?.authorization).toBeUndefined();
      expect(originASecondHopHeaders?.['x-trace']).toBe('kept');
    } finally {
      await serverA.close();
      await serverB.close();
    }
  });

  it('strips API key and credential headers on HTTPS-to-HTTP downgrade redirects', async () => {
    const observedCalls: Array<{ url: string; headers: Record<string, unknown> }> = [];
    const originalAdapter = axios.defaults.adapter;

    axios.defaults.adapter = async (config) => {
      const rawHeaders =
        config.headers && typeof config.headers.toJSON === 'function'
          ? config.headers.toJSON()
          : { ...(config.headers as Record<string, unknown>) };
      const normalizedHeaders: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(rawHeaders)) {
        normalizedHeaders[key.toLowerCase()] = value;
      }
      observedCalls.push({ url: String(config.url), headers: normalizedHeaders });

      if (observedCalls.length === 1) {
        return {
          status: 307,
          statusText: 'Temporary Redirect',
          headers: { location: 'http://api.example.com/v1/messages' },
          config,
          data: '',
        };
      }

      return {
        status: 200,
        statusText: 'OK',
        headers: { 'content-type': 'application/json' },
        config,
        data: { ok: true },
      };
    };

    try {
      const result = await proxyRequest({
        url: 'https://api.example.com/v1/messages',
        method: 'POST',
        headers: {
          'X-API-Key': 'dummy-downgrade-claude-key',
          'api-key': 'dummy-downgrade-api-key',
          'x-goog-api-key': 'dummy-downgrade-goog-key',
          Authorization: 'Bearer dummy-downgrade-token',
          Cookie: 'session=dummy',
          'Proxy-Authorization': 'Basic ZHVtbXk=',
          'anthropic-version': '2023-06-01',
        },
        body: { ping: true },
      });

      expect(result.status).toBe(200);
      expect(observedCalls).toHaveLength(2);
      expect(observedCalls[0].url).toBe('https://api.example.com/v1/messages');
      expect(observedCalls[0].headers['x-api-key']).toBe('dummy-downgrade-claude-key');

      const downgraded = observedCalls[1];
      expect(downgraded.url).toBe('http://api.example.com/v1/messages');
      expect(downgraded.headers['x-api-key']).toBeUndefined();
      expect(downgraded.headers['api-key']).toBeUndefined();
      expect(downgraded.headers['x-goog-api-key']).toBeUndefined();
      expect(downgraded.headers.authorization).toBeUndefined();
      expect(downgraded.headers.cookie).toBeUndefined();
      expect(downgraded.headers['proxy-authorization']).toBeUndefined();
      expect(downgraded.headers['anthropic-version']).toBe('2023-06-01');
    } finally {
      axios.defaults.adapter = originalAdapter;
    }
  });
});

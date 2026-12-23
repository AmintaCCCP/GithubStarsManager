import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const proxyRequestMock = vi.fn();
const validateUrlMock = vi.fn();
let storedGitHubToken: { value: string } | undefined = { value: 'encrypted-token' };
const decryptMock = vi.fn((value: string) => (value === 'encrypted-token' ? 'github-token' : value));

vi.mock('../../src/db/connection.js', () => ({
  getDb: () => ({
    prepare: (sql: string) => ({
      get: (key: string) => {
        if (!sql.includes('FROM settings')) return undefined;
        if (key === 'github_token') return storedGitHubToken;
        if (key === 'proxy_config') return {
          value: JSON.stringify({ enabled: true, type: 'http', host: '127.0.0.1', port: 7890 }),
        };
        return undefined;
      },
    }),
  }),
}));

vi.mock('../../src/services/crypto.js', () => ({
  decrypt: (value: string) => decryptMock(value),
  encrypt: (value: string) => value,
}));

vi.mock('../../src/services/proxyService.js', () => ({
  validateUrl: validateUrlMock,
  proxyRequest: proxyRequestMock,
}));

const { default: proxyRouter } = await import('../../src/routes/proxy.js');

const createTestApp = () => {
  const app = express();
  app.use(express.json());
  app.use(proxyRouter);
  return app;
};

describe('GitHub proxy routes', () => {
  beforeEach(() => {
    proxyRequestMock.mockReset();
    validateUrlMock.mockReset();
    storedGitHubToken = { value: 'encrypted-token' };
    decryptMock.mockReset();
    decryptMock.mockImplementation((value: string) => (value === 'encrypted-token' ? 'github-token' : value));
    proxyRequestMock.mockResolvedValue({ status: 200, data: { ok: true }, headers: { 'content-type': 'application/json' } });
  });

  it('forwards GitHub API request body and configured proxy', async () => {
    const app = createTestApp();

    await request(app)
      .post('/api/proxy/github/gists/abc123')
      .send({
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ description: 'updated' }),
      })
      .expect(200, { ok: true });

    expect(proxyRequestMock).toHaveBeenCalledOnce();
    const options = proxyRequestMock.mock.calls[0][0];
    expect(options.url).toBe('https://api.github.com/gists/abc123');
    expect(options.method).toBe('PATCH');
    expect(options.body).toBe(JSON.stringify({ description: 'updated' }));
    expect(options.headers.Authorization).toBe('Bearer github-token');
    expect(options.headers['Content-Type']).toBe('application/json');
    expect(options.proxyConfig).toMatchObject({ enabled: true, type: 'http', host: '127.0.0.1', port: 7890 });
  });

  it('proxies raw gist file URLs through the configured proxy as text', async () => {
    const app = createTestApp();
    proxyRequestMock.mockResolvedValueOnce({
      status: 200,
      data: 'raw file text',
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });

    await request(app)
      .post('/api/proxy/github-raw')
      .send({ url: 'https://gist.githubusercontent.com/karpathy/8627fe009c40f57531cb18360106ce95/raw/file' })
      .expect(200, 'raw file text');

    expect(validateUrlMock).toHaveBeenCalledWith('https://gist.githubusercontent.com/karpathy/8627fe009c40f57531cb18360106ce95/raw/file');
    expect(proxyRequestMock).toHaveBeenCalledOnce();
    const options = proxyRequestMock.mock.calls[0][0];
    expect(options.url).toBe('https://gist.githubusercontent.com/karpathy/8627fe009c40f57531cb18360106ce95/raw/file');
    expect(options.method).toBe('GET');
    expect(options.preserveRawResponse).toBe(true);
    expect(options.proxyConfig).toMatchObject({ enabled: true, type: 'http', host: '127.0.0.1', port: 7890 });
  });

  it('rejects malformed raw gist URLs as client errors', async () => {
    const app = createTestApp();

    await request(app)
      .post('/api/proxy/github-raw')
      .send({ url: 'not a url' })
      .expect(400, { error: 'Invalid URL format', code: 'INVALID_URL' });

    expect(validateUrlMock).not.toHaveBeenCalled();
    expect(proxyRequestMock).not.toHaveBeenCalled();
  });

  it('rejects raw URLs from non-GitHub content hosts', async () => {
    const app = createTestApp();

    await request(app)
      .post('/api/proxy/github-raw')
      .send({ url: 'https://example.com/file.txt' })
      .expect(400, { error: 'Host example.com not allowed', code: 'HOST_NOT_ALLOWED' });

    expect(validateUrlMock).not.toHaveBeenCalled();
    expect(proxyRequestMock).not.toHaveBeenCalled();
  });

  it('rejects non-HTTPS raw URLs on GitHub raw and gist hosts before proxying', async () => {
    const app = createTestApp();

    for (const url of [
      'http://raw.githubusercontent.com/octocat/Hello-World/main/README',
      'http://gist.githubusercontent.com/karpathy/8627fe009c40f57531cb18360106ce95/raw/file',
    ]) {
      await request(app)
        .post('/api/proxy/github-raw')
        .send({ url })
        .expect(400, { error: 'Protocol http: not allowed', code: 'PROTOCOL_NOT_ALLOWED' });
    }

    expect(validateUrlMock).not.toHaveBeenCalled();
    expect(proxyRequestMock).not.toHaveBeenCalled();
  });

  it('proxies HTTPS raw.githubusercontent.com URLs normally', async () => {
    const app = createTestApp();
    proxyRequestMock.mockResolvedValueOnce({
      status: 200,
      data: '# Hello World',
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });

    await request(app)
      .post('/api/proxy/github-raw')
      .send({ url: 'https://raw.githubusercontent.com/octocat/Hello-World/main/README' })
      .expect(200, '# Hello World');

    expect(validateUrlMock).toHaveBeenCalledWith('https://raw.githubusercontent.com/octocat/Hello-World/main/README');
    expect(proxyRequestMock).toHaveBeenCalledOnce();
    expect(proxyRequestMock.mock.calls[0][0].headers.Authorization).toBe('Bearer github-token');
  });

  it('does not let client raw headers override server GitHub credentials', async () => {
    const app = createTestApp();

    await request(app)
      .post('/api/proxy/github-raw')
      .send({
        url: 'https://gist.githubusercontent.com/karpathy/8627fe009c40f57531cb18360106ce95/raw/file',
        headers: {
          Authorization: 'Bearer client-token',
          'Proxy-Authorization': 'Basic client-proxy',
          Host: 'evil.example.com',
          'Content-Length': '999',
          'X-Custom': 'kept',
        },
      })
      .expect(200, { ok: true });

    expect(proxyRequestMock).toHaveBeenCalledOnce();
    const options = proxyRequestMock.mock.calls[0][0];
    expect(options.headers.Authorization).toBe('Bearer github-token');
    expect(options.headers['Proxy-Authorization']).toBeUndefined();
    expect(options.headers.Host).toBeUndefined();
    expect(options.headers['Content-Length']).toBeUndefined();
    expect(options.headers['X-Custom']).toBe('kept');
  });

  it('relays upstream rate-limit headers to the client and skips unrelated ones', async () => {
    const app = createTestApp();
    proxyRequestMock.mockResolvedValueOnce({
      status: 429,
      data: { error: { message: 'rate limited' } },
      headers: {
        'content-type': 'application/json',
        'retry-after-ms': '2500',
        'retry-after': '5',
        'x-ratelimit-remaining-requests': '12',
        'x-ratelimit-remaining-tokens': '900',
        'x-debug-id': 'secret-upstream-id',
        'set-cookie': 'sid=abc',
      },
    });

    const res = await request(app)
      .post('/api/proxy/github/gists/abc123')
      .send({ method: 'GET' })
      .expect(429);

    expect(res.headers['retry-after-ms']).toBe('2500');
    expect(res.headers['retry-after']).toBe('5');
    expect(res.headers['x-ratelimit-remaining-requests']).toBe('12');
    expect(res.headers['x-ratelimit-remaining-tokens']).toBe('900');
    // 非限流相关头不应透传
    expect(res.headers['x-debug-id']).toBeUndefined();
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('encodes search query parameters exactly once', async () => {
    const app = createTestApp();

    await request(app)
      .post('/api/proxy/github/search/repositories?q=terminal%20file%20manager%20in%3Aname%2Cdescription%2Ctopics&per_page=25')
      .send({ method: 'GET' })
      .expect(200, { ok: true });

    const options = proxyRequestMock.mock.calls[0][0];
    expect(options.url).toBe(
      'https://api.github.com/search/repositories?q=terminal+file+manager+in%3Aname%2Cdescription%2Ctopics&per_page=25',
    );
  });

  it('forwards body.query_params through the dedicated repositories search route', async () => {
    const app = createTestApp();

    await request(app)
      .post('/api/proxy/github/search/repositories')
      .send({
        method: 'GET',
        query_params: { q: 'terminal file manager in:name,description,topics', per_page: '25' },
      })
      .expect(200, { ok: true });

    expect(proxyRequestMock).toHaveBeenCalledOnce();
    const options = proxyRequestMock.mock.calls[0][0];
    expect(options.url).toBe(
      'https://api.github.com/search/repositories?q=terminal+file+manager+in%3Aname%2Cdescription%2Ctopics&per_page=25',
    );
    expect(options.method).toBe('GET');
    expect(options.headers.Authorization).toBe('Bearer github-token');
  });

  it('forwards body.query_params through the dedicated users search route', async () => {
    const app = createTestApp();

    await request(app)
      .post('/api/proxy/github/search/users')
      .send({ query_params: { q: 'octocat', per_page: '10' } })
      .expect(200, { ok: true });

    expect(proxyRequestMock).toHaveBeenCalledOnce();
    expect(proxyRequestMock.mock.calls[0][0].url).toBe(
      'https://api.github.com/search/users?q=octocat&per_page=10',
    );
  });

  it('merges URL query parameters with body.query_params, preferring the body', async () => {
    const app = createTestApp();

    await request(app)
      .post('/api/proxy/github/search/users?q=octocat&per_page=5')
      .send({ query_params: { q: 'hubot', sort: 'repositories' } })
      .expect(200, { ok: true });

    expect(proxyRequestMock.mock.calls[0][0].url).toBe(
      'https://api.github.com/search/users?q=hubot&per_page=5&sort=repositories',
    );
  });

  it('returns 400 GITHUB_TOKEN_NOT_CONFIGURED when github_token is missing', async () => {
    storedGitHubToken = undefined;
    const app = createTestApp();

    await request(app)
      .post('/api/proxy/github/user')
      .send({ method: 'GET' })
      .expect(400, { error: 'GitHub token not configured', code: 'GITHUB_TOKEN_NOT_CONFIGURED' });

    await request(app)
      .post('/api/proxy/github-raw')
      .send({ url: 'https://raw.githubusercontent.com/octocat/Hello-World/main/README' })
      .expect(400, { error: 'GitHub token not configured', code: 'GITHUB_TOKEN_NOT_CONFIGURED' });

    await request(app)
      .post('/api/proxy/github/search/repositories')
      .send({ query_params: { q: 'terminal' } })
      .expect(400, { error: 'GitHub token not configured', code: 'GITHUB_TOKEN_NOT_CONFIGURED' });

    expect(proxyRequestMock).not.toHaveBeenCalled();
  });

  it('returns 500 GITHUB_TOKEN_DECRYPT_FAILED when github_token decryption throws', async () => {
    decryptMock.mockImplementation(() => {
      throw new Error('corrupted ciphertext');
    });
    const app = createTestApp();

    await request(app)
      .post('/api/proxy/github/user')
      .send({ method: 'GET' })
      .expect(500, { error: 'Failed to decrypt GitHub token', code: 'GITHUB_TOKEN_DECRYPT_FAILED' });

    await request(app)
      .post('/api/proxy/github-raw')
      .send({ url: 'https://raw.githubusercontent.com/octocat/Hello-World/main/README' })
      .expect(500, { error: 'Failed to decrypt GitHub token', code: 'GITHUB_TOKEN_DECRYPT_FAILED' });

    await request(app)
      .post('/api/proxy/github/search/repositories')
      .send({ query_params: { q: 'terminal' } })
      .expect(500, { error: 'Failed to decrypt GitHub token', code: 'GITHUB_TOKEN_DECRYPT_FAILED' });

    expect(proxyRequestMock).not.toHaveBeenCalled();
  });
});

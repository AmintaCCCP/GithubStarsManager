import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitHubApiService } from './githubApi';

describe('GitHubApiService.getRepositoryHealthEnrichment error propagation', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('throws when all sub-requests fail due to forbidden/rate-limit errors', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const api = new GitHubApiService('test-token');

    await expect(
      api.getRepositoryHealthEnrichment('octo', 'repo', { defaultBranch: 'main' }),
    ).rejects.toThrow();
  });

  it('throws on fatal 401 unauthorized response when no meaningful data is returned', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ message: 'Bad credentials' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const api = new GitHubApiService('expired-token');

    await expect(
      api.getRepositoryHealthEnrichment('octo', 'repo', { defaultBranch: 'main' }),
    ).rejects.toThrow(/401|Bad credentials|token expired or invalid/i);
  });

  it('throws on 429 rate limit response when no meaningful data is returned', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
        status: 429,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const api = new GitHubApiService('token');

    await expect(
      api.getRepositoryHealthEnrichment('octo', 'repo', { defaultBranch: 'main' }),
    ).rejects.toThrow(/429|rate limit/i);
  });

  it('succeeds when base requests succeed even if security advisories return 404', async () => {
    globalThis.fetch = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/security-advisories')) {
        return Promise.resolve(new Response('Not Found', { status: 404 }));
      }
      if (url.includes('/community/profile')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              files: { readme: { url: 'x' }, license: { spdx_id: 'MIT' } },
              documentation: null,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url.includes('/stats/commit_activity')) {
        return Promise.resolve(new Response('', { status: 202 }));
      }
      return Promise.resolve(
        new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    const api = new GitHubApiService('token');
    const result = await api.getRepositoryHealthEnrichment('octo', 'repo', {
      defaultBranch: 'main',
    });

    expect(result.hasReadme).toBe(true);
    expect(result.commitActivityStatus).toBe('computing');
    expect(result.securityAdvisories).toBeUndefined();
  });

  it('propagates 401 GITHUB_TOKEN_INVALID_ERROR even when commit_activity returns 202 computing', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/stats/commit_activity')) {
        return Promise.resolve(
          new Response(JSON.stringify({}), {
            status: 202,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ message: 'Bad credentials' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    const api = new GitHubApiService('expired-token');
    await expect(
      api.getRepositoryHealthEnrichment('octo', 'repo', {
        defaultBranch: 'main',
        commitActivityRetryDelayMs: 0,
      }),
    ).rejects.toThrow(/token|invalid|expired|unauthorized/i);
  });
});

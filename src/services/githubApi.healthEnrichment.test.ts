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
      commitActivityRetryDelayMs: 0,
    });

    expect(result.hasReadme).toBe(true);
    expect(result.commitActivityStatus).toBe('computing');
    expect(result.securityAdvisories).toBeNull();
  });

  it('returns null for security advisories on 404 when called with includeBase=false', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response('Not Found', { status: 404 }));
    const api = new GitHubApiService('token');

    const result = await api.getRepositoryHealthEnrichment('octo', 'repo', {
      defaultBranch: 'main',
      includeBase: false,
      includeAdvisories: true,
    });

    expect(result.securityAdvisories).toBeNull();
    expect(result.fetchedAt).toBeDefined();
  });

  it('returns null for repo-scoped non-rate-limit 403 on security advisories', async () => {
    globalThis.fetch = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/security-advisories')) {
        return Promise.resolve(
          new Response(JSON.stringify({ message: 'Repository access blocked' }), {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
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
      includeBase: false,
      includeAdvisories: true,
    });
    expect(result.securityAdvisories).toBeNull();
  });

  it('returns null for GitHubTokenPermissionError (PAT lacks advisory scope) when called with includeBase=false', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ message: 'Resource not accessible by personal access token' }),
        {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        },
      ),
    );

    const api = new GitHubApiService('fine-grained-token');
    const result = await api.getRepositoryHealthEnrichment('octo', 'repo', {
      defaultBranch: 'main',
      includeBase: false,
      includeAdvisories: true,
    });
    expect(result.securityAdvisories).toBeNull();
  });

  it('throws on global 403 rate limit for security advisories', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ message: 'You have exceeded a secondary rate limit' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const api = new GitHubApiService('token');
    await expect(
      api.getRepositoryHealthEnrichment('octo', 'repo', {
        defaultBranch: 'main',
        includeBase: false,
        includeAdvisories: true,
      }),
    ).rejects.toThrow(/403|rate limit/i);
  });

  it('throws when commit_activity returns 202 computing and all other base endpoints return 500', async () => {
    vi.useFakeTimers();
    try {
      globalThis.fetch = vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/stats/commit_activity')) {
          return Promise.resolve(new Response('', { status: 202 }));
        }
        if (url.includes('/security-advisories')) {
          return Promise.resolve(new Response('Not Found', { status: 404 }));
        }
        return Promise.resolve(
          new Response(JSON.stringify({ message: 'Internal Server Error' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      });

      const api = new GitHubApiService('token');
      const promise = api.getRepositoryHealthEnrichment('octo', 'repo', {
        defaultBranch: 'main',
        commitActivityRetryDelayMs: 0,
      });
      const expectation = expect(promise).rejects.toThrow(/500|Internal Server Error/i);
      await vi.runAllTimersAsync();
      await expectation;
    } finally {
      vi.useRealTimers();
    }
  });

  it('succeeds when commit_activity returns ready 200 data even if all other base endpoints return 500', async () => {
    vi.useFakeTimers();
    try {
      const weeks = Array.from({ length: 52 }, () => ({ total: 2 }));
      globalThis.fetch = vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/stats/commit_activity')) {
          return Promise.resolve(
            new Response(JSON.stringify(weeks), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({ message: 'Internal Server Error' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      });

      const api = new GitHubApiService('token');
      const promise = api.getRepositoryHealthEnrichment('octo', 'repo', {
        defaultBranch: 'main',
        commitActivityRetryDelayMs: 0,
      });
      await vi.runAllTimersAsync();
      const result = await promise;

      expect(result.commitActivityStatus).toBe('ready');
      expect(result.commitActivity52w).toHaveLength(52);
    } finally {
      vi.useRealTimers();
    }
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

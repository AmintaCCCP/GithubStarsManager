import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __reset403WarnStateForTest,
  GitHubApiService,
  GitHubArchivedRepositoryError,
  GitHubTokenPermissionError,
  isGitHubArchivedRepositoryError,
} from './githubApi';

beforeEach(() => __reset403WarnStateForTest());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('GitHubApiService.isRepositoryStarred', () => {
  it.each([
    [204, true],
    [404, false],
  ])('maps HTTP %i to %s', async (status, expected) => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(null, { status, statusText: status === 404 ? 'Not Found' : 'No Content' }),
      );
    vi.stubGlobal('fetch', fetchMock);
    expect(await new GitHubApiService('test-token').isRepositoryStarred('owner', 'repo')).toBe(
      expected,
    );
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.github.com/user/starred/owner/repo');
  });

  it('propagates permission failures instead of treating them as unstarred', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(null, { status: 403, statusText: 'Forbidden' })),
    );
    await expect(
      new GitHubApiService('test-token').isRepositoryStarred('owner', 'repo'),
    ).rejects.toThrow('403');
  });

  it('identifies a PAT permission failure without conflating it with rate limiting', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response(
            JSON.stringify({ message: 'Resource not accessible by personal access token' }),
            { status: 403, statusText: 'Forbidden', headers: { 'X-RateLimit-Remaining': '4999' } },
          ),
        ),
    );
    await expect(
      new GitHubApiService('test-token').isRepositoryStarred('owner', 'repo'),
    ).rejects.toBeInstanceOf(GitHubTokenPermissionError);
  });

  it('does not reuse a previous zero rate limit for a later permission failure', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, { status: 204, headers: { 'X-RateLimit-Remaining': '0' } }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ message: 'Resource not accessible by personal access token' }),
          { status: 403, statusText: 'Forbidden' },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);
    const api = new GitHubApiService('test-token');
    expect(await api.isRepositoryStarred('owner', 'first')).toBe(true);
    await expect(api.isRepositoryStarred('owner', 'second')).rejects.toBeInstanceOf(
      GitHubTokenPermissionError,
    );
  });

  it('uses the configured backend proxy', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    const api = new GitHubApiService('test-token');
    api.setBackendUrl('https://backend.example/api');
    await api.isRepositoryStarred('owner', 'repo');
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://backend.example/api/proxy/github/user/starred/owner/repo',
    );
  });
});

describe('GitHubApiService star/unstar archived repository handling', () => {
  const starActions = [
    ['unstarRepository', (api: GitHubApiService) => api.unstarRepository('owner', 'repo')],
    ['starRepository', (api: GitHubApiService) => api.starRepository('owner', 'repo')],
  ] as const;

  it.each(starActions)(
    '%s throws GitHubArchivedRepositoryError without probing when 403 body mentions archived',
    async (_name, invoke) => {
      const archivedMessage = 'Repository was archived so is read-only.';
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: archivedMessage }), {
          status: 403,
          statusText: 'Forbidden',
          headers: { 'X-RateLimit-Remaining': '4999' },
        }),
      );
      vi.stubGlobal('fetch', fetchMock);

      const promise = invoke(new GitHubApiService('test-token'));
      await expect(promise).rejects.toBeInstanceOf(GitHubArchivedRepositoryError);
      await expect(promise).rejects.toMatchObject({
        name: 'GitHubArchivedRepositoryError',
        message: archivedMessage,
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each(starActions)(
    '%s probes /repos/{owner}/{repo} on generic 403 and throws GitHubArchivedRepositoryError when archived is true',
    async (_name, invoke) => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ message: 'Forbidden' }), {
            status: 403,
            statusText: 'Forbidden',
            headers: { 'X-RateLimit-Remaining': '4999' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ archived: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      vi.stubGlobal('fetch', fetchMock);

      const error = await invoke(new GitHubApiService('test-token')).catch((err) => err);
      expect(isGitHubArchivedRepositoryError(error)).toBe(true);
      expect(error).toBeInstanceOf(GitHubArchivedRepositoryError);
      expect(error.message).toBe('Repository was archived so is read-only.');
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls[1][0]).toBe('https://api.github.com/repos/owner/repo');
    },
  );

  it.each(starActions)(
    '%s rethrows original 403 error when /repos/{owner}/{repo} probe returns archived: false',
    async (_name, invoke) => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ message: 'Resource protected by organization SAML enforcement.' }),
            {
              status: 403,
              statusText: 'Forbidden',
              headers: { 'X-RateLimit-Remaining': '4999' },
            },
          ),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ archived: false }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      vi.stubGlobal('fetch', fetchMock);

      const error = await invoke(new GitHubApiService('test-token')).catch((err) => err);
      expect(isGitHubArchivedRepositoryError(error)).toBe(false);
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toBe('GitHub API error: 403 Forbidden');
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it.each(starActions)(
    '%s rethrows original 403 error when /repos/{owner}/{repo} probe fails',
    async (_name, invoke) => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 403, statusText: 'Forbidden' }))
        .mockResolvedValueOnce(new Response(null, { status: 404, statusText: 'Not Found' }));
      vi.stubGlobal('fetch', fetchMock);

      const error = await invoke(new GitHubApiService('test-token')).catch((err) => err);
      expect(isGitHubArchivedRepositoryError(error)).toBe(false);
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toBe('GitHub API error: 403 Forbidden');
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it.each(starActions)(
    '%s does not probe or convert GitHubTokenPermissionError on 403',
    async (_name, invoke) => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ message: 'Resource not accessible by personal access token' }),
          {
            status: 403,
            statusText: 'Forbidden',
            headers: { 'X-RateLimit-Remaining': '4999' },
          },
        ),
      );
      vi.stubGlobal('fetch', fetchMock);

      const error = await invoke(new GitHubApiService('test-token')).catch((err) => err);
      expect(error).toBeInstanceOf(GitHubTokenPermissionError);
      expect(isGitHubArchivedRepositoryError(error)).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each(starActions)(
    '%s does not probe or convert rate-limit 403 (X-RateLimit-Remaining: 0)',
    async (_name, invoke) => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
          status: 403,
          statusText: 'Forbidden',
          headers: { 'X-RateLimit-Remaining': '0' },
        }),
      );
      vi.stubGlobal('fetch', fetchMock);

      const error = await invoke(new GitHubApiService('test-token')).catch((err) => err);
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toMatch(/rate limit exceeded/);
      expect(isGitHubArchivedRepositoryError(error)).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each(starActions)(
    '%s does not probe or convert 404 errors into GitHubArchivedRepositoryError',
    async (_name, invoke) => {
      const fetchMock = vi
        .fn()
        .mockResolvedValue(new Response(null, { status: 404, statusText: 'Not Found' }));
      vi.stubGlobal('fetch', fetchMock);

      const error = await invoke(new GitHubApiService('test-token')).catch((err) => err);
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toBe('GitHub API error: 404 Not Found');
      expect(isGitHubArchivedRepositoryError(error)).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it('parses response.clone().json() only once for a generic 403 response', async () => {
    const cloneJson = vi.fn().mockResolvedValue({ message: 'Forbidden' });
    const clone = vi.fn(() => ({ json: cloneJson }));
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        statusText: 'Forbidden',
        headers: { get: () => null },
        clone,
      } as unknown as Response)
      .mockResolvedValueOnce(new Response(JSON.stringify({ archived: false }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      new GitHubApiService('test-token').unstarRepository('owner', 'repo'),
    ).rejects.toThrow('GitHub API error: 403 Forbidden');
    expect(clone).toHaveBeenCalledTimes(1);
    expect(cloneJson).toHaveBeenCalledTimes(1);
  });

  it.each(starActions)(
    '%s skips /repos/{owner}/{repo} probe and rethrows original 403 when X-RateLimit-Remaining is below 100',
    async (_name, invoke) => {
      const futureResetEpoch = Math.floor(Date.now() / 1000) + 600;
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: 'Forbidden' }), {
          status: 403,
          statusText: 'Forbidden',
          headers: {
            'X-RateLimit-Remaining': '99',
            'X-RateLimit-Reset': String(futureResetEpoch),
          },
        }),
      );
      vi.stubGlobal('fetch', fetchMock);

      const error = await invoke(new GitHubApiService('test-token')).catch((err) => err);
      expect(isGitHubArchivedRepositoryError(error)).toBe(false);
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toBe('GitHub API error: 403 Forbidden');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each(starActions)(
    '%s retains /repos/{owner}/{repo} probe when X-RateLimit-Remaining is 100',
    async (_name, invoke) => {
      const futureResetEpoch = Math.floor(Date.now() / 1000) + 600;
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ message: 'Forbidden' }), {
            status: 403,
            statusText: 'Forbidden',
            headers: {
              'X-RateLimit-Remaining': '100',
              'X-RateLimit-Reset': String(futureResetEpoch),
            },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ archived: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      vi.stubGlobal('fetch', fetchMock);

      const error = await invoke(new GitHubApiService('test-token')).catch((err) => err);
      expect(isGitHubArchivedRepositoryError(error)).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it('isGitHubArchivedRepositoryError matches instances and Error objects with matching name', () => {
    expect(isGitHubArchivedRepositoryError(new GitHubArchivedRepositoryError())).toBe(true);
    const crossRealm = new Error('Repository was archived so is read-only.');
    crossRealm.name = 'GitHubArchivedRepositoryError';
    expect(isGitHubArchivedRepositoryError(crossRealm)).toBe(true);
    expect(isGitHubArchivedRepositoryError(new GitHubTokenPermissionError())).toBe(false);
    expect(isGitHubArchivedRepositoryError({ name: 'GitHubArchivedRepositoryError' })).toBe(false);
    expect(isGitHubArchivedRepositoryError(null)).toBe(false);
  });
});

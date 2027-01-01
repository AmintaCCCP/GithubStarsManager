import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitHubApiService, GitHubTokenPermissionError, hasGistScope } from './githubApi';

describe('GitHubApiService Gist scope preflight & error metadata', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  describe('hasGistScope', () => {
    it('returns true when gist scope is present, false when absent, and null when unknown', () => {
      expect(hasGistScope(['public_repo', 'gist', 'user'])).toBe(true);
      expect(hasGistScope(['public_repo', 'user'])).toBe(false);
      expect(hasGistScope([])).toBe(false);
      expect(hasGistScope(null)).toBeNull();
      expect(hasGistScope(undefined)).toBeNull();
    });
  });

  describe('checkGistScope', () => {
    it('returns granted when X-OAuth-Scopes includes gist', async () => {
      global.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ login: 'AmintaCCCP' }), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'X-OAuth-Scopes': 'public_repo, GIST, user',
          },
        }),
      );
      const api = new GitHubApiService('test-classic-token');
      const result = await api.checkGistScope();
      expect(result).toEqual({ status: 'granted', scopes: ['public_repo', 'gist', 'user'] });
    });

    it('returns missing when X-OAuth-Scopes lacks gist (including empty header)', async () => {
      global.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ login: 'AmintaCCCP' }), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'X-OAuth-Scopes': 'public_repo, user',
          },
        }),
      );
      const api = new GitHubApiService('test-classic-token');
      expect(await api.checkGistScope()).toEqual({
        status: 'missing',
        scopes: ['public_repo', 'user'],
      });

      global.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ login: 'AmintaCCCP' }), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'X-OAuth-Scopes': '',
          },
        }),
      );
      expect(await api.checkGistScope()).toEqual({
        status: 'missing',
        scopes: [],
      });
    });

    it('returns unknown when X-OAuth-Scopes header is absent (Fine-grained PAT)', async () => {
      global.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ login: 'AmintaCCCP' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      const api = new GitHubApiService('test-fine-grained-token');
      const result = await api.checkGistScope();
      expect(result).toEqual({ status: 'unknown', scopes: null });
    });
  });

  describe('Gist API error metadata', () => {
    it('attaches oauthScopes, acceptedOAuthScopes, method, and endpoint on 404 responses', async () => {
      global.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: 'Not Found' }), {
          status: 404,
          statusText: 'Not Found',
          headers: {
            'Content-Type': 'application/json',
            'X-OAuth-Scopes': 'public_repo, user',
            'X-Accepted-OAuth-Scopes': 'gist',
          },
        }),
      );

      const api = new GitHubApiService('test-classic-token');
      await expect(
        api.createGist({
          description: 'test',
          public: false,
          files: [{ filename: 'a.json', content: '{}' }],
        }),
      ).rejects.toMatchObject({
        status: 404,
        githubMessage: 'Not Found',
        oauthScopes: ['public_repo', 'user'],
        acceptedOAuthScopes: ['gist'],
        endpoint: '/gists',
        method: 'POST',
      });
    });

    it('throws GitHubTokenPermissionError on Fine-grained PAT 403 responses', async () => {
      global.fetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ message: 'Resource not accessible by personal access token' }),
          {
            status: 403,
            statusText: 'Forbidden',
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      );

      const api = new GitHubApiService('test-fine-grained-token');
      await expect(api.getGist('8f3a9c2e11114b1d')).rejects.toBeInstanceOf(
        GitHubTokenPermissionError,
      );
    });
  });
});

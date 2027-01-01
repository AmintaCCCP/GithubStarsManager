import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitHubApiService, hasWorkflowScope } from './githubApi';

describe('GitHubApiService workflow Contents API & scope preflight', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  describe('hasWorkflowScope', () => {
    it('returns true when workflow scope is present, false when absent, and null when unknown', () => {
      expect(hasWorkflowScope(['repo', 'workflow'])).toBe(true);
      expect(hasWorkflowScope(['repo', 'read:user'])).toBe(false);
      expect(hasWorkflowScope(null)).toBeNull();
      expect(hasWorkflowScope(undefined)).toBeNull();
    });
  });

  describe('checkWorkflowScope', () => {
    it('returns granted when X-OAuth-Scopes includes workflow', async () => {
      global.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ login: 'AmintaCCCP' }), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'X-OAuth-Scopes': 'repo, workflow',
          },
        }),
      );
      const api = new GitHubApiService('ghp_test');
      const result = await api.checkWorkflowScope();
      expect(result).toEqual({ status: 'granted', scopes: ['repo', 'workflow'] });
    });

    it('normalizes scope header whitespace and case before matching', async () => {
      global.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ login: 'AmintaCCCP' }), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'X-OAuth-Scopes': ' repo , WORKFLOW ',
          },
        }),
      );
      const api = new GitHubApiService('ghp_test');
      const result = await api.checkWorkflowScope();
      expect(result.status).toBe('granted');
      expect(result.scopes).toEqual(['repo', 'workflow']);
    });

    it('returns missing when X-OAuth-Scopes lacks workflow', async () => {
      global.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ login: 'AmintaCCCP' }), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'X-OAuth-Scopes': 'repo, read:user',
          },
        }),
      );
      const api = new GitHubApiService('ghp_test');
      const result = await api.checkWorkflowScope();
      expect(result).toEqual({ status: 'missing', scopes: ['repo', 'read:user'] });
    });

    it('returns unknown when X-OAuth-Scopes header is absent (Fine-grained PAT)', async () => {
      global.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ login: 'AmintaCCCP' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      const api = new GitHubApiService('github_pat_test');
      const result = await api.checkWorkflowScope();
      expect(result).toEqual({ status: 'unknown', scopes: null });
    });
  });

  describe('getWorkflowFileContent', () => {
    it('returns decoded UTF-8 YAML content and sha when file exists', async () => {
      const yaml = 'name: GSM Sync Upstream\n# 中文注释\n';
      const encoded = Buffer.from(yaml, 'utf-8').toString('base64');
      global.fetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            path: '.github/workflows/gsm-sync-upstream.yml',
            sha: 'abc123sha',
            encoding: 'base64',
            content: encoded,
            html_url: 'https://github.com/u/r/blob/main/.github/workflows/gsm-sync-upstream.yml',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
      const api = new GitHubApiService('ghp_test');
      const snapshot = await api.getWorkflowFileContent(
        'u',
        'r',
        '.github/workflows/gsm-sync-upstream.yml',
        'main',
      );
      expect(snapshot).toEqual({
        exists: true,
        path: '.github/workflows/gsm-sync-upstream.yml',
        sha: 'abc123sha',
        content: yaml,
        htmlUrl: 'https://github.com/u/r/blob/main/.github/workflows/gsm-sync-upstream.yml',
      });
    });

    it('returns exists=false on HTTP 404', async () => {
      global.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: 'Not Found' }), {
          status: 404,
          statusText: 'Not Found',
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      const api = new GitHubApiService('ghp_test');
      const snapshot = await api.getWorkflowFileContent(
        'u',
        'r',
        '.github/workflows/gsm-sync-upstream.yml',
      );
      expect(snapshot).toEqual({
        exists: false,
        path: '.github/workflows/gsm-sync-upstream.yml',
        sha: null,
        content: null,
        htmlUrl: null,
      });
    });
  });

  describe('upsertWorkflowFile & deleteWorkflowFile', () => {
    it('sends PUT with base64 content, sha, and branch for the managed workflow path', async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            content: {
              path: '.github/workflows/gsm-sync-upstream.yml',
              sha: 'newsha999',
              html_url: 'https://github.com/u/r/blob/main/.github/workflows/gsm-sync-upstream.yml',
            },
            commit: { sha: 'commit777' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
      global.fetch = fetchMock;

      const api = new GitHubApiService('ghp_test');
      const result = await api.upsertWorkflowFile(
        'u',
        'r',
        '.github/workflows/gsm-sync-upstream.yml',
        {
          content: 'name: GSM Sync Upstream\n',
          message: 'chore: install cloud sync workflow',
          branch: 'main',
          sha: 'oldsha111',
        },
      );

      expect(result).toEqual({
        path: '.github/workflows/gsm-sync-upstream.yml',
        sha: 'newsha999',
        htmlUrl: 'https://github.com/u/r/blob/main/.github/workflows/gsm-sync-upstream.yml',
        commitSha: 'commit777',
      });

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(init.method).toBe('PUT');
      const body = JSON.parse(String(init.body)) as Record<string, string>;
      expect(body.sha).toBe('oldsha111');
      expect(body.branch).toBe('main');
      expect(Buffer.from(body.content, 'base64').toString('utf-8')).toBe(
        'name: GSM Sync Upstream\n',
      );
    });

    it('encodes non-ASCII workflow content as UTF-8-safe base64 on upsert', async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            content: {
              path: '.github/workflows/gsm-sync-upstream.yml',
              sha: 'newsha-cjk',
              html_url: null,
            },
            commit: { sha: 'commit-cjk' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
      global.fetch = fetchMock;

      const yaml = 'name: GSM Sync Upstream\n# 中文注释 🚀 café\n';
      const api = new GitHubApiService('ghp_test');
      await api.upsertWorkflowFile('u', 'r', '.github/workflows/gsm-sync-upstream.yml', {
        content: yaml,
        message: 'chore: install',
        branch: 'main',
      });

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(String(init.body)) as Record<string, string>;
      expect(Buffer.from(body.content, 'base64').toString('utf-8')).toBe(yaml);
      expect(Buffer.from(body.content, 'base64').toString('utf-8')).toContain('中文注释');
    });

    it('rejects writing or deleting any non-managed workflow file path', async () => {
      const api = new GitHubApiService('ghp_test');
      const rejectedPaths = [
        '.github/workflows/ci.yml',
        '.github/workflows/gsm-sync-upstream.yml/../ci.yml',
        '.github/workflows/../workflows/gsm-sync-upstream.yml',
        './.github/workflows/gsm-sync-upstream.yml',
        '.github/workflows/GSM-SYNC-UPSTREAM.YML',
        'gsm-sync-upstream.yml',
      ];

      for (const rejected of rejectedPaths) {
        await expect(
          api.upsertWorkflowFile('u', 'r', rejected, {
            content: 'name: CI',
            message: 'hack',
          }),
        ).rejects.toThrow(/non-managed workflow path/i);

        await expect(
          api.deleteWorkflowFile('u', 'r', rejected, {
            sha: 'abc',
            message: 'hack',
          }),
        ).rejects.toThrow(/non-managed workflow path/i);
      }
    });

    it('sends DELETE with sha and message for the managed workflow path', async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ commit: { sha: 'del123' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      global.fetch = fetchMock;

      const api = new GitHubApiService('ghp_test');
      await api.deleteWorkflowFile('u', 'r', '.github/workflows/gsm-sync-upstream.yml', {
        sha: 'sha123',
        message: 'chore: uninstall cloud sync workflow',
        branch: 'main',
      });

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(init.method).toBe('DELETE');
      const body = JSON.parse(String(init.body)) as Record<string, string>;
      expect(body).toEqual({
        sha: 'sha123',
        message: 'chore: uninstall cloud sync workflow',
        branch: 'main',
      });
    });

    it('propagates HTTP 409 conflict error status on stale sha', async () => {
      global.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: 'sha does not match' }), {
          status: 409,
          statusText: 'Conflict',
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const api = new GitHubApiService('ghp_test');
      await expect(
        api.upsertWorkflowFile('u', 'r', '.github/workflows/gsm-sync-upstream.yml', {
          content: 'name: GSM Sync Upstream\n',
          message: 'update',
          sha: 'stale',
        }),
      ).rejects.toMatchObject({ status: 409 });
    });
  });
});

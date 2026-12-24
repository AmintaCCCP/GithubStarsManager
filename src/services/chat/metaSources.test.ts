import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repository } from '../../types';
import type { GitHubApiService } from '../githubApi';
import { META_ISSUES_TARGET, META_RELEASES_TARGET } from '../repositoryChatMetaSources';
import { fetchMetaIssues, fetchMetaReleases } from './metaSources';
import type { EvidenceToolbox } from './turnLifecycle';

const repository: Repository = {
  id: 1,
  name: 'demo',
  full_name: 'owner/demo',
  description: 'Demo repo',
  html_url: 'https://github.com/owner/demo',
  stargazers_count: 1,
  forks_count: 0,
  forks: 0,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  pushed_at: '2026-01-01T00:00:00.000Z',
  owner: { login: 'owner', avatar_url: 'https://example.com/avatar.png' },
  topics: [],
};

const makeInvokeTool = (forcedError?: {
  errorCode: 'budget_exhausted' | 'duplicate_action' | 'tool_error';
  message: string;
}): EvidenceToolbox['invokeTool'] =>
  vi.fn(async (_name, _params, _summary, _stage, _round, _detail, action) => {
    if (forcedError) return { ok: false as const, ...forcedError };
    try {
      return { ok: true as const, value: await action(new AbortController().signal) };
    } catch (error) {
      return {
        ok: false as const,
        errorCode: 'tool_error' as const,
        message: (error as Error).message,
      };
    }
  });

describe('metaSources helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('fetches releases, handles empty releases, enforces duplicate/cap guards, and rolls back on tool_error', async () => {
    const getRepositoryReleases = vi
      .fn()
      .mockRejectedValueOnce(new Error('network blip'))
      .mockResolvedValueOnce([]);
    const github = { getRepositoryReleases } as unknown as GitHubApiService;
    const metaFetched = new Set<string>();
    const context = {
      github,
      repository,
      owner: 'owner',
      repo: 'demo',
      language: 'en' as const,
      metaFetched,
      invokeTool: makeInvokeTool(),
    };

    // First attempt fails with tool_error -> metaFetched rolled back.
    const failed = await fetchMetaReleases(context, 1);
    expect(failed).toEqual({
      ok: false,
      reason: 'tool_failed',
      errorCode: 'tool_error',
      message: 'network blip',
    });
    expect(metaFetched.has(META_RELEASES_TARGET)).toBe(false);

    // Retry succeeds with empty releases -> returns synthetic no-releases evidence and marks metaFetched.
    const emptyOk = await fetchMetaReleases(context, 2);
    expect(emptyOk.ok).toBe(true);
    if (emptyOk.ok) {
      expect(emptyOk.evidences).toHaveLength(1);
      expect(emptyOk.evidences[0].path).toBe('releases-empty.md');
    }
    expect(metaFetched.has(META_RELEASES_TARGET)).toBe(true);

    // Third call is rejected as already_fetched.
    expect(await fetchMetaReleases(context, 3)).toEqual({ ok: false, reason: 'already_fetched' });
  });

  it('does not roll back metaFetched on budget_exhausted', async () => {
    const metaFetched = new Set<string>();
    const result = await fetchMetaReleases(
      {
        github: {} as GitHubApiService,
        repository,
        owner: 'owner',
        repo: 'demo',
        language: 'en',
        metaFetched,
        invokeTool: makeInvokeTool({ errorCode: 'budget_exhausted', message: 'budget reached' }),
      },
      1,
    );

    expect(result).toEqual({
      ok: false,
      reason: 'tool_failed',
      errorCode: 'budget_exhausted',
      message: 'budget reached',
    });
    expect(metaFetched.has(META_RELEASES_TARGET)).toBe(true);
  });

  it('searches issues with fallback question, hydrates comments, and rolls back on tool_error', async () => {
    const searchRepositoryIssues = vi
      .fn()
      .mockRejectedValueOnce(new Error('rate limited'))
      .mockResolvedValueOnce([
        {
          number: 42,
          title: 'Crash on startup',
          state: 'closed',
          html_url: 'https://github.com/owner/demo/issues/42',
          body: 'Fails on macOS',
          comments: 1,
          created_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-01-02T00:00:00.000Z',
          labels: ['bug'],
        },
      ]);
    const getRepositoryIssueComments = vi.fn().mockResolvedValue([
      {
        author: 'alice',
        body: 'Fixed by updating config.',
        created_at: '2026-01-02T00:00:00.000Z',
      },
    ]);
    const github = {
      searchRepositoryIssues,
      getRepositoryIssueComments,
    } as unknown as GitHubApiService;
    const metaFetched = new Set<string>();
    const context = {
      github,
      repository,
      owner: 'owner',
      repo: 'demo',
      language: 'en' as const,
      metaFetched,
      invokeTool: makeInvokeTool(),
    };

    const failed = await fetchMetaIssues(context, [], 'Why does it crash on startup?', 1);
    expect(failed).toEqual({
      ok: false,
      reason: 'tool_failed',
      errorCode: 'tool_error',
      message: 'rate limited',
    });
    expect(metaFetched.has(META_ISSUES_TARGET)).toBe(false);

    const ok = await fetchMetaIssues(context, [], 'Why does it crash on startup?', 2);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.evidences).toHaveLength(1);
      expect(ok.evidences[0].path).toBe('issue-42.md');
      expect(ok.evidences[0].excerpt).toContain('Fixed by updating config.');
    }
    expect(searchRepositoryIssues).toHaveBeenLastCalledWith(
      'owner',
      'demo',
      ['Why does it crash on startup?'],
      expect.any(Object),
    );
    expect(getRepositoryIssueComments).toHaveBeenCalledTimes(1);
    expect(metaFetched.has(META_ISSUES_TARGET)).toBe(true);
  });
});

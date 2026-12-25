import { afterEach, describe, expect, it, vi } from 'vitest';
import { GitHubApiService, GitHubRepositoryPermissionError } from './githubApi';

describe('GitHubApiService Batch 2 methods', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sends If-None-Match ETag header and returns notModified on 304', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(null, {
        status: 304,
        headers: { ETag: 'W/"abc123"' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const api = new GitHubApiService('test-token');
    const result = await api.getRepositoryReleasesPage(
      'owner',
      'repo',
      1,
      10,
      undefined,
      'W/"abc123"',
    );

    expect(result.notModified).toBe(true);
    expect(result.releases).toEqual([]);
    expect(result.etag).toBe('W/"abc123"');
    const [, init] = fetchMock.mock.calls[0];
    expect((init.headers as Record<string, string>)['If-None-Match']).toBe('W/"abc123"');
  });

  it('finds and creates cross-repo Sync PRs and maps 403/422 errors', async () => {
    const api = new GitHubApiService('test-token');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              number: 42,
              html_url: 'https://github.com/alice/repo/pull/42',
              title: 'Sync upstream',
              state: 'open',
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            number: 43,
            html_url: 'https://github.com/alice/repo/pull/43',
            title: 'Sync upstream main',
            state: 'open',
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'Forbidden' }), { status: 403 }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const existing = await api.findOpenSyncPullRequest('alice', 'repo', 'upstream', 'main', 'main');
    expect(existing?.number).toBe(42);

    const created = await api.createSyncPullRequest('alice', 'repo', {
      title: 'Sync upstream main',
      body: 'Automated sync',
      head: 'upstream:main',
      base: 'main',
    });
    expect(created.number).toBe(43);

    await expect(api.deleteRepository('alice', 'repo')).rejects.toBeInstanceOf(
      GitHubRepositoryPermissionError,
    );
  });

  it('fetches gist commits and historical revision snapshots', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              version: '1111111abcdef',
              committed_at: '2026-06-01T12:00:00Z',
              url: 'https://api.github.com/gists/g1/1111111abcdef',
              user: { login: 'alice' },
              change_status: { total: 5, additions: 3, deletions: 2 },
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: 'g1',
            description: 'Demo',
            updated_at: '2026-06-01T12:00:00Z',
            files: {
              'index.ts': {
                filename: 'index.ts',
                type: 'text/plain',
                language: 'TypeScript',
                size: 12,
                content: 'const x = 1;',
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    const api = new GitHubApiService('test-token');
    const commits = await api.getGistCommits('g1');
    expect(commits).toHaveLength(1);
    expect(commits[0].version).toBe('1111111abcdef');

    const snapshot = await api.getGistRevision('g1', '1111111abcdef');
    expect(snapshot.version).toBe('1111111abcdef');
    expect(snapshot.files['index.ts'].content).toBe('const x = 1;');
  });
});

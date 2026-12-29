import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitHubApiService } from './githubApi';

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

describe('GitHubApiService.checkForkSyncNeeded', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns structured behind result with compareUrl and riskSignals', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const parsed = new URL(typeof input === 'string' ? input : input.toString());
      if (parsed.pathname === '/repos/alice/demo/compare/upstream:main...alice:main') {
        return jsonResponse({
          status: 'behind',
          behind_by: 4,
          ahead_by: 0,
          html_url: 'https://github.com/alice/demo/compare/upstream:main...alice:main',
          files: [{ filename: 'src/app.ts', status: 'modified' }],
        });
      }
      return jsonResponse({}, 404);
    });

    const api = new GitHubApiService('test-token');
    const result = await api.checkForkSyncNeeded('alice', 'demo', 'main', 'upstream/demo');

    expect(result.status).toBe('behind');
    expect(result.behindBy).toBe(4);
    expect(result.aheadBy).toBe(0);
    expect(result.compareUrl).toBe(
      'https://github.com/alice/demo/compare/upstream:main...alice:main',
    );
    expect(result.riskSignals.highDeletionRisk).toBe(false);
    expect(result.riskSignals.hasAnyRisk).toBe(false);
  });

  it('compares against the upstream default branch when the fork renamed its default branch', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const parsed = new URL(typeof input === 'string' ? input : input.toString());
      if (parsed.pathname === '/repos/alice/demo') {
        return jsonResponse({
          archived: false,
          default_branch: 'trunk',
          parent: {
            owner: { login: 'upstream' },
            full_name: 'upstream/demo',
            html_url: 'https://github.com/upstream/demo',
            default_branch: 'master',
            archived: false,
          },
        });
      }
      if (parsed.pathname === '/repos/alice/demo/compare/upstream:master...alice:trunk') {
        return jsonResponse({
          status: 'behind',
          behind_by: 1,
          ahead_by: 0,
          html_url: 'https://github.com/alice/demo/compare/upstream:master...alice:trunk',
          files: [],
        });
      }
      return jsonResponse({}, 404);
    });

    const api = new GitHubApiService('test-token');
    const result = await api.checkForkSyncNeeded('alice', 'demo', 'trunk');

    expect(result.status).toBe('behind');
    expect(result.parentDefaultBranch).toBe('master');
    expect(String(fetchMock.mock.calls[1][0])).toContain(
      '/repos/alice/demo/compare/upstream:master...alice:trunk',
    );
  });

  it('reports upstream_missing when a non-default branch has no same-named upstream branch', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ message: 'Not Found' }, 404));

    const api = new GitHubApiService('test-token');
    const result = await api.checkForkSyncNeeded(
      'alice',
      'demo',
      'feat/local-only',
      'upstream/demo',
      undefined,
      {
        upstreamBranch: 'feat/local-only',
        isNonDefaultBranch: true,
        parentDefaultBranch: 'main',
      },
    );

    expect(result.status).toBe('upstream_missing');
    expect(result.parentDefaultBranch).toBe('main');
  });

  it('returns diverged, ahead, and identical statuses accurately', async () => {
    const api = new GitHubApiService('test-token');

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        status: 'diverged',
        behind_by: 2,
        ahead_by: 3,
        html_url: 'https://github.com/alice/demo/compare/div',
        files: [],
      }),
    );
    const diverged = await api.checkForkSyncNeeded('alice', 'demo', 'main', 'upstream/demo');
    expect(diverged.status).toBe('diverged');
    expect(diverged.behindBy).toBe(2);
    expect(diverged.aheadBy).toBe(3);

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        status: 'ahead',
        behind_by: 0,
        ahead_by: 5,
        html_url: 'https://github.com/alice/demo/compare/ahead',
        files: [],
      }),
    );
    const ahead = await api.checkForkSyncNeeded('alice', 'demo', 'main', 'upstream/demo');
    expect(ahead.status).toBe('ahead');
    expect(ahead.aheadBy).toBe(5);

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        status: 'identical',
        behind_by: 0,
        ahead_by: 0,
        html_url: 'https://github.com/alice/demo/compare/same',
        files: [],
      }),
    );
    const identical = await api.checkForkSyncNeeded('alice', 'demo', 'main', 'upstream/demo');
    expect(identical.status).toBe('identical');
  });

  it('flags high-deletion and workflow file changes from compare files payload', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        status: 'behind',
        behind_by: 1,
        ahead_by: 0,
        html_url: 'https://github.com/alice/demo/compare/wipe',
        files: [
          { filename: 'src/a.ts', status: 'removed' },
          { filename: 'src/b.ts', status: 'removed' },
          { filename: '.github/workflows/ci.yml', status: 'modified' },
        ],
      }),
    );

    const api = new GitHubApiService('test-token');
    const result = await api.checkForkSyncNeeded('alice', 'demo', 'main', 'upstream/demo');

    expect(result.status).toBe('behind');
    expect(result.riskSignals.highDeletionRisk).toBe(true);
    expect(result.riskSignals.removedFilesCount).toBe(2);
    expect(result.riskSignals.workflowFilesChanged).toBe(true);
    expect(result.riskSignals.hasAnyRisk).toBe(true);
  });

  it('returns detached when GET /repos/{owner}/{repo} has no parent', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const parsed = new URL(typeof input === 'string' ? input : input.toString());
      if (parsed.pathname === '/repos/alice/orphan') {
        return jsonResponse({ archived: false });
      }
      return jsonResponse({}, 404);
    });

    const api = new GitHubApiService('test-token');
    const result = await api.checkForkSyncNeeded('alice', 'orphan', 'main');

    expect(result.status).toBe('detached');
    expect(result.behindBy).toBe(0);
    expect(result.aheadBy).toBe(0);
  });

  it('returns check_failed with errorReason when API request fails', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ message: 'Not Found' }, 404));

    const api = new GitHubApiService('test-token');
    const result = await api.checkForkSyncNeeded('alice', 'missing', 'main', 'upstream/missing');

    expect(result.status).toBe('check_failed');
    expect(result.errorReason).toBeTruthy();
  });

  it('issues 2 REST calls without parentFullName and only 1 compare call when parentFullName is provided', async () => {
    const requestedPaths: string[] = [];

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = new URL(
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      );
      requestedPaths.push(url.pathname);

      if (url.pathname === '/repos/tamina/demo-fork') {
        return jsonResponse({
          parent: {
            owner: { login: 'upstream' },
            full_name: 'upstream/demo-fork',
            html_url: 'https://github.com/upstream/demo-fork',
          },
        });
      }
      if (url.pathname === '/repos/tamina/demo-fork/compare/upstream:main...tamina:main') {
        return jsonResponse({ status: 'behind', behind_by: 3, ahead_by: 0 });
      }
      return jsonResponse({ message: 'Not Found' }, 404);
    });

    const api = new GitHubApiService('test-token');

    const firstResult = await api.checkForkSyncNeeded('tamina', 'demo-fork', 'main');
    expect(firstResult.status).toBe('behind');
    expect(firstResult.behindBy).toBe(3);
    expect(firstResult.parentFullName).toBe('upstream/demo-fork');
    expect(firstResult.parentHtmlUrl).toBe('https://github.com/upstream/demo-fork');
    expect(requestedPaths).toEqual([
      '/repos/tamina/demo-fork',
      '/repos/tamina/demo-fork/compare/upstream:main...tamina:main',
    ]);

    requestedPaths.length = 0;

    const repeatResult = await api.checkForkSyncNeeded(
      'tamina',
      'demo-fork',
      'main',
      'upstream/demo-fork',
    );
    expect(repeatResult.status).toBe('behind');
    expect(repeatResult.behindBy).toBe(3);
    expect(repeatResult.parentFullName).toBe('upstream/demo-fork');
    expect(repeatResult.parentHtmlUrl).toBeUndefined();
    expect(requestedPaths).toEqual(['/repos/tamina/demo-fork/compare/upstream:main...tamina:main']);
  });

  it('short-circuits immediately without calling fetch when passed an already-aborted AbortSignal', async () => {
    const controller = new AbortController();
    controller.abort();

    const api = new GitHubApiService('test-token');
    await expect(
      api.checkForkSyncNeeded('alice', 'demo', 'main', 'upstream/demo', controller.signal),
    ).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('forwards AbortSignal to fetch and rejects when aborted mid-flight', async () => {
    const controller = new AbortController();

    fetchMock.mockImplementation(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          if (signal?.aborted) {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
            return;
          }
          signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          });
        }),
    );

    const api = new GitHubApiService('test-token');
    const promise = api.checkForkSyncNeeded(
      'tamina',
      'demo-fork',
      'main',
      'upstream/demo-fork',
      controller.signal,
    );

    controller.abort();
    await expect(promise).rejects.toThrow();
  });
});

describe('GitHubApiService.getRepositoryWorkflows', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns an empty array when GitHub responds with an empty workflows list', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ total_count: 0, workflows: [] }));

    const api = new GitHubApiService('test-token');
    const result = await api.getRepositoryWorkflows('alice', 'demo');

    expect(result).toEqual([]);
  });

  it('rethrows HTTP 403/429 and network errors instead of silently returning an empty array', async () => {
    const api = new GitHubApiService('test-token');

    fetchMock.mockResolvedValueOnce(jsonResponse({ message: 'API rate limit exceeded' }, 429));
    await expect(api.getRepositoryWorkflows('alice', 'demo')).rejects.toThrow();

    fetchMock.mockResolvedValueOnce(jsonResponse({ message: 'Forbidden' }, 403));
    await expect(api.getRepositoryWorkflows('alice', 'demo')).rejects.toThrow();

    vi.useFakeTimers();
    try {
      fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
      const promise = api.getRepositoryWorkflows('alice', 'demo');
      const assertion = expect(promise).rejects.toThrow('Failed to fetch');
      await vi.runAllTimersAsync();
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('GitHubApiService.graphqlFetchViewerUpstreamPullRequests & deleteBranchRef', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fetches viewer PRs via /graphql only (never /search/issues) and filters to matching fork -> upstream pairs', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        data: {
          viewer: {
            pullRequests: {
              nodes: [
                {
                  number: 42,
                  title: 'Fix multi-branch sync',
                  state: 'OPEN',
                  url: 'https://github.com/upstream/demo/pull/42',
                  headRefName: 'feat/multi-branch',
                  baseRefName: 'main',
                  headRef: { name: 'feat/multi-branch' },
                  headRepository: { nameWithOwner: 'alice/demo' },
                  baseRepository: { nameWithOwner: 'upstream/demo' },
                  reviewDecision: 'APPROVED',
                  updatedAt: '2026-09-01T10:00:00Z',
                  mergedAt: null,
                  commits: {
                    nodes: [
                      {
                        commit: {
                          statusCheckRollup: { state: 'SUCCESS' },
                        },
                      },
                    ],
                  },
                },
                {
                  number: 18,
                  title: 'Merged docs fix',
                  state: 'MERGED',
                  url: 'https://github.com/upstream/demo/pull/18',
                  headRefName: 'docs/typo',
                  baseRefName: 'main',
                  headRef: null,
                  headRepository: { nameWithOwner: 'alice/demo' },
                  baseRepository: { nameWithOwner: 'upstream/demo' },
                  reviewDecision: 'APPROVED',
                  updatedAt: '2026-08-20T10:00:00Z',
                  mergedAt: '2026-08-21T10:00:00Z',
                  commits: { nodes: [] },
                },
                {
                  number: 99,
                  title: 'Unrelated repo PR',
                  state: 'OPEN',
                  url: 'https://github.com/other/repo/pull/99',
                  headRefName: 'fix/other',
                  baseRefName: 'main',
                  headRef: { name: 'fix/other' },
                  headRepository: { nameWithOwner: 'alice/unrelated' },
                  baseRepository: { nameWithOwner: 'other/repo' },
                  reviewDecision: null,
                  updatedAt: '2026-09-01T11:00:00Z',
                  mergedAt: null,
                  commits: { nodes: [] },
                },
              ],
            },
          },
        },
      }),
    );

    const api = new GitHubApiService('test-token');
    const result = await api.graphqlFetchViewerUpstreamPullRequests([
      {
        id: 101,
        fork: true,
        full_name: 'alice/demo',
        parent: { full_name: 'upstream/demo' },
      } as unknown as import('../types').ForkRepo,
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [requestUrl] = fetchMock.mock.calls[0];
    expect(String(requestUrl)).toContain('/graphql');
    expect(String(requestUrl)).not.toContain('/search/issues');

    expect(result[101]).toHaveLength(2);
    expect(result[101][0]).toMatchObject({
      number: 42,
      state: 'OPEN',
      reviewDecision: 'APPROVED',
      ciStatus: 'SUCCESS',
      headRefName: 'feat/multi-branch',
      headBranchExists: true,
    });
    expect(result[101][1]).toMatchObject({
      number: 18,
      state: 'MERGED',
      headRefName: 'docs/typo',
      headBranchExists: false,
    });
  });

  it('refuses to delete the default branch and treats 404/422 as idempotent success in deleteBranchRef', async () => {
    const api = new GitHubApiService('test-token');

    await expect(
      api.deleteBranchRef('alice', 'demo', 'main', { defaultBranch: 'main' }),
    ).rejects.toThrow(/CANNOT_DELETE_DEFAULT_BRANCH/);
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    const deleted = await api.deleteBranchRef('alice', 'demo', 'feat/old', {
      defaultBranch: 'main',
    });
    expect(deleted.deleted).toBe(true);
    expect(deleted.alreadyDeleted).toBeFalsy();
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      '/repos/alice/demo/git/refs/heads/feat/old',
    );
    expect(fetchMock.mock.calls[0][1]?.method).toBe('DELETE');

    fetchMock.mockResolvedValueOnce(jsonResponse({ message: 'Reference does not exist' }, 422));
    const alreadyGone = await api.deleteBranchRef('alice', 'demo', 'feat/old', {
      defaultBranch: 'main',
    });
    expect(alreadyGone).toEqual({ deleted: true, alreadyDeleted: true });
  });

  it('paginates graphqlFetchViewerUpstreamPullRequests with cursor up to maxPages, stops early on hasNextPage=false, and extracts isDraft', async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          data: {
            viewer: {
              pullRequests: {
                pageInfo: { hasNextPage: true, endCursor: 'cursor-page-1' },
                nodes: [
                  {
                    number: 101,
                    title: 'WIP: Draft PR on page 1',
                    url: 'https://github.com/upstream/demo/pull/101',
                    state: 'OPEN',
                    isDraft: true,
                    reviewDecision: null,
                    headRefName: 'feat/draft-work',
                    baseRefName: 'main',
                    headRef: { name: 'feat/draft-work' },
                    headRepository: { nameWithOwner: 'alice/demo' },
                    baseRepository: { nameWithOwner: 'upstream/demo' },
                    updatedAt: '2026-09-02T10:00:00Z',
                    mergedAt: null,
                    commits: { nodes: [] },
                  },
                ],
              },
            },
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          data: {
            viewer: {
              pullRequests: {
                pageInfo: { hasNextPage: false, endCursor: 'cursor-page-2' },
                nodes: [
                  {
                    number: 102,
                    title: 'Ready PR on page 2',
                    url: 'https://github.com/upstream/demo/pull/102',
                    state: 'OPEN',
                    isDraft: false,
                    reviewDecision: 'APPROVED',
                    headRefName: 'feat/page-2',
                    baseRefName: 'main',
                    headRef: { name: 'feat/page-2' },
                    headRepository: { nameWithOwner: 'alice/demo' },
                    baseRepository: { nameWithOwner: 'upstream/demo' },
                    updatedAt: '2026-09-01T10:00:00Z',
                    mergedAt: null,
                    commits: { nodes: [] },
                  },
                ],
              },
            },
          },
        }),
      );

    const api = new GitHubApiService('test-token');
    const result = await api.graphqlFetchViewerUpstreamPullRequests(
      [
        {
          id: 101,
          fork: true,
          full_name: 'alice/demo',
          parent: { full_name: 'upstream/demo' },
        } as unknown as import('../types').ForkRepo,
      ],
      { maxPages: 3 },
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const secondCallBody = JSON.parse(String(fetchMock.mock.calls[1][1]?.body ?? '{}'));
    expect(secondCallBody.variables).toEqual({ first: 50, after: 'cursor-page-1' });
    expect(result[101]).toHaveLength(2);
    expect(result[101][0]).toMatchObject({ number: 101, state: 'OPEN', isDraft: true });
    expect(result[101][1]).toMatchObject({ number: 102, state: 'OPEN', isDraft: false });
  });

  it('caps graphqlFetchViewerUpstreamPullRequests at maxPages when hasNextPage stays true', async () => {
    const makePage = (num: number, cursor: string) =>
      jsonResponse({
        data: {
          viewer: {
            pullRequests: {
              pageInfo: { hasNextPage: true, endCursor: cursor },
              nodes: [
                {
                  number: num,
                  title: `PR #${num}`,
                  url: `https://github.com/upstream/demo/pull/${num}`,
                  state: 'OPEN',
                  isDraft: false,
                  reviewDecision: null,
                  headRefName: `feat/pr-${num}`,
                  baseRefName: 'main',
                  headRef: { name: `feat/pr-${num}` },
                  headRepository: { nameWithOwner: 'alice/demo' },
                  baseRepository: { nameWithOwner: 'upstream/demo' },
                  updatedAt: '2026-09-01T10:00:00Z',
                  mergedAt: null,
                  commits: { nodes: [] },
                },
              ],
            },
          },
        },
      });

    fetchMock
      .mockResolvedValueOnce(makePage(1, 'c1'))
      .mockResolvedValueOnce(makePage(2, 'c2'))
      .mockResolvedValueOnce(makePage(3, 'c3'));

    const api = new GitHubApiService('test-token');
    const result = await api.graphqlFetchViewerUpstreamPullRequests(
      [
        {
          id: 101,
          fork: true,
          full_name: 'alice/demo',
          parent: { full_name: 'upstream/demo' },
        } as unknown as import('../types').ForkRepo,
      ],
      { maxPages: 2 },
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result[101].map((pr) => pr.number)).toEqual([1, 2]);
  });

  it('encodes branch segments safely in Compare API URL while preserving slashes and colons', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        status: 'behind',
        behind_by: 2,
        ahead_by: 0,
        html_url:
          'https://github.com/alice/demo/compare/upstream:feat/foo%231...alice:feat/foo%231',
      }),
    );

    const api = new GitHubApiService('test-token');
    const result = await api.checkForkSyncNeeded('alice', 'demo', 'feat/foo#1', 'upstream/demo');

    expect(result.status).toBe('behind');
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      '/repos/alice/demo/compare/upstream:feat/foo%231...alice:feat/foo%231',
    );
  });
});

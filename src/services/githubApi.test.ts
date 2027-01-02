import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Gist, Repository, Release } from '../types';
import { githubStatusStore } from '../hooks/githubStatusStore';
import { logger } from './logger';
import { isAbortError } from '../utils/abortUtils';
import {
  __reset403WarnStateForTest,
  __setGithubSearchPacingForTest,
  BACKEND_PROXY_UNAUTHORIZED_ERROR,
  GITHUB_TOKEN_INVALID_ERROR,
  GitHubApiService,
  parseLastPageFromLinkHeader,
} from './githubApi';

beforeEach(() => {
  __setGithubSearchPacingForTest(0);
});

const makeRepository = (
  id: number,
  fullName: string,
  overrides: Partial<Repository> = {},
): Repository => {
  const [owner, name] = fullName.split('/');
  return {
    id,
    name,
    full_name: fullName,
    description: null,
    html_url: `https://github.com/${fullName}`,
    stargazers_count: 1,
    forks_count: 0,
    forks: 0,
    language: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    pushed_at: '2026-01-01T00:00:00.000Z',
    owner: { login: owner, avatar_url: `https://github.com/${owner}.png` },
    topics: [],
    ...overrides,
  };
};

const makeRelease = (
  id: number,
  publishedAt: string,
  overrides: Partial<Release> = {},
): Release => ({
  id,
  tag_name: `v${id}`,
  name: `Release ${id}`,
  body: null,
  published_at: publishedAt,
  html_url: `https://github.com/owner/repo/releases/tag/v${id}`,
  assets: [
    {
      id: 100 + id,
      name: 'app.dmg',
      size: 1000,
      download_count: 0,
      browser_download_url: 'https://example.com/app.dmg',
      content_type: 'application/octet-stream',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    },
  ],
  repository: { id: 0, full_name: 'owner/repo', name: 'repo' },
  ...overrides,
});

const releasePage = (releases: Release[], hasMore = false) => ({ releases, hasMore });

describe('GitHubApiService.getMultipleRepositoryReleases asset refresh', () => {
  it('collects the latest release per already-synced repo when refreshExistingAssets is enabled', async () => {
    const service = new GitHubApiService('token');
    const latest = makeRelease(1, '2026-01-03T00:00:00.000Z');
    const older = makeRelease(2, '2026-01-01T00:00:00.000Z');

    // 已同步仓库：水印在 01-02，最新 Release(01-03) 在水印之后（fresh），老 Release 在水印前。
    vi.spyOn(service, 'getRepositoryReleasesPage').mockResolvedValueOnce(
      releasePage([latest, older]) as never,
    );

    const repo = makeRepository(10, 'owner/repo', {
      has_fetched_releases: true,
      last_release_fetch_time: '2026-01-02T00:00:00.000Z',
    });

    const result = await service.getMultipleRepositoryReleases([repo], {
      includePreRelease: true,
      refreshExistingAssets: true,
    });

    // 新列表包含水印后的最新 Release
    expect(result.releases.map((r) => r.id)).toEqual([1]);
    // 最新 Release 也被收集，用于资产指纹比对，且带上了仓库 id
    expect(result.latestReleases).toHaveLength(1);
    expect(result.latestReleases![0].id).toBe(1);
    expect(result.latestReleases![0].repository.id).toBe(10);
  });

  it('collects latest release even when it is below the watermark (already fetched)', async () => {
    const service = new GitHubApiService('token');
    const latest = makeRelease(1, '2026-01-01T00:00:00.000Z'); // 水印之前
    const older = makeRelease(2, '2025-12-01T00:00:00.000Z');

    // 返回一页包含两条，都在水印之前，故 releases 为空，但最新条仍应被收集
    vi.spyOn(service, 'getRepositoryReleasesPage').mockResolvedValueOnce(
      releasePage([latest, older]) as never,
    );

    const repo = makeRepository(10, 'owner/repo', {
      has_fetched_releases: true,
      last_release_fetch_time: '2026-01-02T00:00:00.000Z',
    });

    const result = await service.getMultipleRepositoryReleases([repo], {
      includePreRelease: true,
      refreshExistingAssets: true,
    });

    expect(result.releases).toHaveLength(0);
    expect(result.latestReleases).toHaveLength(1);
    expect(result.latestReleases![0].id).toBe(1);
    expect(result.latestReleases![0].repository.id).toBe(10);
  });

  it('does not populate latestReleases when refreshExistingAssets is disabled', async () => {
    const service = new GitHubApiService('token');
    const latest = makeRelease(1, '2026-01-03T00:00:00.000Z');

    vi.spyOn(service, 'getRepositoryReleasesPage').mockResolvedValueOnce(
      releasePage([latest]) as never,
    );

    const repo = makeRepository(10, 'owner/repo', {
      has_fetched_releases: true,
      last_release_fetch_time: '2026-01-02T00:00:00.000Z',
    });

    const result = await service.getMultipleRepositoryReleases([repo], {
      includePreRelease: true,
      refreshExistingAssets: false,
    });

    expect(result.latestReleases).toBeUndefined();
  });

  it('skips a prerelease latest when includePreRelease is false and collects the newest stable release instead', async () => {
    const service = new GitHubApiService('token');
    const prerelease = makeRelease(1, '2026-01-05T00:00:00.000Z', { prerelease: true });
    const stable = makeRelease(2, '2026-01-04T00:00:00.000Z');

    // 第一页第一条是新发布（预发布），其下才是最新的正式发行
    vi.spyOn(service, 'getRepositoryReleasesPage').mockResolvedValueOnce(
      releasePage([prerelease, stable]) as never,
    );

    const repo = makeRepository(10, 'owner/repo', {
      has_fetched_releases: true,
      last_release_fetch_time: '2026-01-02T00:00:00.000Z',
    });

    const result = await service.getMultipleRepositoryReleases([repo], {
      includePreRelease: false,
      refreshExistingAssets: true,
    });

    // 最新 Release 应跳过预发布，收集到第一个正式发行
    expect(result.latestReleases).toHaveLength(1);
    expect(result.latestReleases![0].id).toBe(2);
    expect(result.latestReleases![0].repository.id).toBe(10);
  });

  it('continues past page one of only prereleases to collect the newest stable release', async () => {
    const service = new GitHubApiService('token');
    // 第一页 10 条全是预发布（且都在水印之后），第二页才出现正式版
    const page1 = Array.from({ length: 10 }, (_, i) =>
      makeRelease(100 + i, `2026-01-${String(20 - i).padStart(2, '0')}T00:00:00.000Z`, {
        prerelease: true,
      }),
    );
    const stable = makeRelease(50, '2026-01-05T00:00:00.000Z');
    const older = makeRelease(40, '2025-12-01T00:00:00.000Z');

    vi.spyOn(service, 'getRepositoryReleasesPage')
      .mockResolvedValueOnce(releasePage(page1, true) as never)
      .mockResolvedValueOnce(releasePage([stable, older]) as never);

    const repo = makeRepository(10, 'owner/repo', {
      has_fetched_releases: true,
      last_release_fetch_time: '2026-01-02T00:00:00.000Z',
    });

    const result = await service.getMultipleRepositoryReleases([repo], {
      includePreRelease: false,
      refreshExistingAssets: true,
    });

    expect(result.latestReleases).toHaveLength(1);
    expect(result.latestReleases![0].id).toBe(50);
    expect(result.latestReleases![0].repository.id).toBe(10);
    // 正式版在水印之后，应进入新列表；预发布被 includePreRelease=false 过滤
    expect(result.releases.map((r) => r.id)).toEqual([50]);
  });
});

describe('GitHubApiService.getAllWatchedRepositories', () => {
  it('paginates /user/subscriptions only and stops on a partial page', async () => {
    const service = new GitHubApiService('token');
    const emptyHeaders = { link: null, rateLimitRemaining: null, retryAfterSeconds: null };
    const makeRequestWithHeadersSpy = vi
      .spyOn(
        service as unknown as { makeRequestWithHeaders: () => Promise<unknown> },
        'makeRequestWithHeaders',
      )
      .mockResolvedValueOnce({
        data: Array.from({ length: 100 }, (_, i) => makeRepository(i + 1, `owner/repo-${i + 1}`)),
        headers: emptyHeaders,
      } as never)
      .mockResolvedValueOnce({
        data: [makeRepository(999, 'owner/last')],
        headers: emptyHeaders,
      } as never);

    const repos = await service.getAllWatchedRepositories();

    expect(repos).toHaveLength(101);
    // 固定分页行为与端点序列：只走 /user/subscriptions
    // （旧的 /users/{login}/subscriptions 并行合并已整体移除，由编译器兜底）
    expect(
      makeRequestWithHeadersSpy.mock.calls.map(
        (call: unknown[]) => (call[0] as string).split('?')[0],
      ),
    ).toEqual(['/user/subscriptions', '/user/subscriptions']);
  });
});

describe('GitHubApiService.getRepositoryReleases draft filtering', () => {
  it('excludes draft releases with null publication times from direct GitHub results', async () => {
    const service = new GitHubApiService('token');
    const draft = {
      ...makeRelease(1, '2026-01-03T00:00:00.000Z'),
      draft: true,
      published_at: null,
    };
    const published = makeRelease(2, '2026-01-02T00:00:00.000Z');
    vi.spyOn(
      service as unknown as { makeRequestWithHeaders: () => Promise<unknown> },
      'makeRequestWithHeaders',
    ).mockResolvedValueOnce({
      data: [draft, published],
      headers: { link: null, rateLimitRemaining: null, retryAfterSeconds: null },
    } as never);

    const releases = await service.getRepositoryReleases('owner', 'repo');

    expect(releases).toEqual([
      expect.objectContaining({ id: published.id, published_at: published.published_at }),
    ]);
  });
});

describe('GitHubApiService.searchRepositoryIssues', () => {
  it('strips embedded qualifiers, boolean operators, and prefixed tokens from untrusted keywords', async () => {
    const service = new GitHubApiService('token');
    const makeRequestSpy = vi
      .spyOn(service as unknown as { makeRequest: () => Promise<unknown> }, 'makeRequest')
      .mockResolvedValueOnce({ total_count: 0, items: [] } as never);

    await service.searchRepositoryIssues('owner', 'repo', [
      'crash repo:other/repo is:pr',
      'OR (repo:github/docs)',
      '-repo:owner/repo',
      'audio crackle',
      'user:someone label:good-first-issue',
      'AND -is:open',
    ]);

    const endpoint = (makeRequestSpy.mock.calls as unknown as Array<[string]>)[0]?.[0] ?? '';
    expect(endpoint.startsWith('/search/issues?q=')).toBe(true);
    // 固定的仓库范围 + is:issue 之外，只允许纯文本关键词存活：
    // 限定符（任何位置）、括号分组、-/+ 前缀与布尔操作符全部被剥离。
    const query = decodeURIComponent(
      endpoint.slice('/search/issues?q='.length).split('&')[0] ?? '',
    );
    expect(query.split(/\s+/)).toEqual([
      'repo:owner/repo',
      'is:issue',
      'crash',
      'audio',
      'crackle',
    ]);
  });

  it('does not call the search endpoint when no plain-text keywords survive sanitization', async () => {
    const service = new GitHubApiService('token');
    const makeRequestSpy = vi.spyOn(
      service as unknown as { makeRequest: () => Promise<unknown> },
      'makeRequest',
    );

    await expect(
      service.searchRepositoryIssues('owner', 'repo', [
        'repo:other/repo',
        'OR AND NOT',
        '-is:pr',
        '(repo:github/docs)',
      ]),
    ).resolves.toEqual([]);

    // 裸 repo+is:issue 查询会命中仓库内任意 Issue：无纯文本关键词时不得发起请求。
    expect(makeRequestSpy).not.toHaveBeenCalled();
  });

  it('normalizes search hits into bounded issue reads', async () => {
    const service = new GitHubApiService('token');
    vi.spyOn(
      service as unknown as { makeRequest: () => Promise<unknown> },
      'makeRequest',
    ).mockResolvedValueOnce({
      total_count: 1,
      items: [
        {
          number: 42,
          title: 'App crashes on start',
          state: 'closed',
          html_url: 'https://github.com/owner/repo/issues/42',
          body: 'Crash body',
          comments: 2,
          updated_at: '2026-06-01T00:00:00.000Z',
          labels: [{ name: 'bug' }, { name: 'crash' }],
        },
      ],
    } as never);

    await expect(service.searchRepositoryIssues('owner', 'repo', ['crash'])).resolves.toEqual([
      {
        number: 42,
        title: 'App crashes on start',
        state: 'closed',
        html_url: 'https://github.com/owner/repo/issues/42',
        body: 'Crash body',
        comments: 2,
        updated_at: '2026-06-01T00:00:00.000Z',
        labels: ['bug', 'crash'],
      },
    ]);
  });
});

describe('GitHubApiService repository chat read APIs', () => {
  it('resolves default branch, immutable head SHA, and a recursive tree through tagged read requests', async () => {
    const service = new GitHubApiService('token');
    const makeRequestSpy = vi
      .spyOn(service as unknown as { makeRequest: () => Promise<unknown> }, 'makeRequest')
      .mockResolvedValueOnce({ default_branch: 'main' } as never)
      .mockResolvedValueOnce({ sha: 'abcdef1234567890' } as never)
      .mockResolvedValueOnce({
        sha: 'tree-sha',
        truncated: false,
        tree: [{ path: 'src/App.tsx', type: 'blob', sha: 'file-sha' }],
      } as never);

    await expect(service.getRepositoryMeta('owner', 'repo')).resolves.toEqual({
      defaultBranch: 'main',
    });
    await expect(service.getRepositoryHeadSha('owner', 'repo', 'main')).resolves.toBe(
      'abcdef1234567890',
    );
    await expect(
      service.getRepositoryTree('owner', 'repo', 'abcdef1234567890'),
    ).resolves.toMatchObject({
      ref: 'abcdef1234567890',
      sha: 'tree-sha',
      truncated: false,
      entries: [{ path: 'src/App.tsx', type: 'blob' }],
    });

    expect(makeRequestSpy.mock.calls.map((call: unknown[]) => call[1])).toEqual([
      { operationTag: 'repository-chat:meta' },
      { operationTag: 'repository-chat:head-sha' },
      { operationTag: 'repository-chat:tree' },
    ]);
  });

  it('reads a text file at the supplied immutable ref and rejects sensitive paths before any request', async () => {
    const service = new GitHubApiService('token');
    const makeRequestSpy = vi
      .spyOn(service as unknown as { makeRequest: () => Promise<unknown> }, 'makeRequest')
      .mockResolvedValueOnce({
        type: 'file',
        path: 'src/App.tsx',
        sha: 'file-sha',
        size: 20,
        encoding: 'base64',
        content: btoa('export const App = () => null;'),
      } as never);

    await expect(
      service.getRepositoryFile('owner', 'repo', 'src/App.tsx', 'abcdef1234567890'),
    ).resolves.toMatchObject({
      path: 'src/App.tsx',
      ref: 'abcdef1234567890',
      sha: 'file-sha',
      content: 'export const App = () => null;',
    });
    const requestCalls = makeRequestSpy.mock.calls as unknown as Array<[string]>;
    expect(requestCalls[0]?.[0]).toContain('?ref=abcdef1234567890');

    await expect(
      service.getRepositoryFile('owner', 'repo', '.env.production', 'abcdef1234567890'),
    ).rejects.toThrow(/excluded/i);
    await expect(
      service.getRepositoryFile('owner', 'repo', 'package-lock.json', 'abcdef1234567890'),
    ).rejects.toThrow(/excluded/i);
    await expect(
      service.getRepositoryFile('owner', 'repo', 'config/secrets.json', 'abcdef1234567890'),
    ).rejects.toThrow(/excluded/i);
    await expect(
      service.getRepositoryFile('owner', 'repo', 'config/credentials.json', 'abcdef1234567890'),
    ).rejects.toThrow(/excluded/i);
    await expect(
      service.getRepositoryFile('owner', 'repo', 'keys/private_key.txt', 'abcdef1234567890'),
    ).rejects.toThrow(/excluded/i);
    await expect(
      service.getRepositoryFile('owner', 'repo', 'keys/id_rsa.pub', 'abcdef1234567890'),
    ).rejects.toThrow(/excluded/i);
    expect(makeRequestSpy).toHaveBeenCalledTimes(1);
  });

  it('allows a bounded Markdown evidence file at the pinned SHA without weakening the normal file limit or sensitive-path guard', async () => {
    const service = new GitHubApiService('token');
    const largeMarkdown = `# Deployment\n\n${'documented content\n'.repeat(8_000)}`;
    expect(new TextEncoder().encode(largeMarkdown).byteLength).toBeGreaterThan(96 * 1024);
    expect(new TextEncoder().encode(largeMarkdown).byteLength).toBeLessThan(512 * 1024);
    const makeRequestSpy = vi
      .spyOn(service as unknown as { makeRequest: () => Promise<unknown> }, 'makeRequest')
      .mockResolvedValue({
        type: 'file',
        path: 'docs/deployment.markdown',
        sha: 'markdown-sha',
        size: new TextEncoder().encode(largeMarkdown).byteLength,
        encoding: 'base64',
        content: btoa(largeMarkdown),
      } as never);

    await expect(
      service.getRepositoryFile('owner', 'repo', 'docs/deployment.markdown', 'abcdef1234567890'),
    ).rejects.toThrow(/96 KB/i);
    await expect(
      service.getRepositoryMarkdownEvidenceFile(
        'owner',
        'repo',
        'docs/deployment.markdown',
        'abcdef1234567890',
      ),
    ).resolves.toMatchObject({
      path: 'docs/deployment.markdown',
      ref: 'abcdef1234567890',
      sha: 'markdown-sha',
      content: largeMarkdown,
    });
    await expect(
      service.getRepositoryMarkdownEvidenceFile(
        'owner',
        'repo',
        'docs/credentials.md',
        'abcdef1234567890',
      ),
    ).rejects.toThrow(/excluded/i);
    await expect(
      service.getRepositoryMarkdownEvidenceFile('owner', 'repo', 'src/main.ts', 'abcdef1234567890'),
    ).rejects.toThrow(/not Markdown/i);

    const requestCalls = makeRequestSpy.mock.calls as unknown as Array<
      [string, { operationTag?: string } | undefined]
    >;
    expect(requestCalls).toHaveLength(2);
    expect(requestCalls[1]?.[0]).toContain('?ref=abcdef1234567890');
    expect(requestCalls[1]?.[1]).toEqual({ operationTag: 'repository-chat:markdown-evidence' });
  });
});

describe('GitHubApiService 401 来源区分', () => {
  const makeJsonResponse = (status: number, body: unknown): Response =>
    ({
      ok: status >= 200 && status < 300,
      status,
      statusText: status === 401 ? 'Unauthorized' : '',
      headers: { get: () => null },
      json: async () => body,
    }) as unknown as Response;

  const setBackendProxy = (service: GitHubApiService) => {
    (service as unknown as { backendUrl: string | null }).backendUrl = 'http://localhost:3000/api';
    (service as unknown as { backendAuthToken: string | null }).backendAuthToken = 'secret';
  };

  afterEach(() => {
    vi.mocked(window.fetch).mockReset();
  });

  it('代理凭据 401（code=UNAUTHORIZED）抛出 BACKEND_PROXY_UNAUTHORIZED_ERROR', async () => {
    const service = new GitHubApiService('token');
    setBackendProxy(service);
    vi.mocked(window.fetch).mockResolvedValue(
      makeJsonResponse(401, { error: 'Unauthorized', code: 'UNAUTHORIZED' }),
    );

    await expect(service.getCurrentUser()).rejects.toThrow(BACKEND_PROXY_UNAUTHORIZED_ERROR);
    expect(window.fetch).toHaveBeenCalledWith(
      'http://localhost:3000/api/proxy/github/user',
      expect.anything(),
    );
  });

  it('代理 401（code=AUTH_NOT_CONFIGURED）映射为指向 API Secret 的双语文案，而不是 GitHub token 无效', async () => {
    const service = new GitHubApiService('token');
    setBackendProxy(service);
    vi.mocked(window.fetch).mockResolvedValue(
      makeJsonResponse(401, {
        error: 'The server generated its own API secret (security hardening).',
        code: 'AUTH_NOT_CONFIGURED',
      }),
    );

    const error: unknown = await service.getCurrentUser().catch((e: unknown) => e);
    // 关键断言：不得落入 GITHUB_TOKEN_INVALID_ERROR（否则会误导用户去重置 GitHub Token）
    expect((error as Error).message).not.toBe(GITHUB_TOKEN_INVALID_ERROR);
    // 双语注册表文案（zh/en）均包含 "API Secret" 指引
    expect((error as Error).message).toContain('API Secret');
  });

  it('代理转发的 GitHub 401（无 code 标记）仍映射为 GITHUB_TOKEN_INVALID_ERROR', async () => {
    const service = new GitHubApiService('token');
    setBackendProxy(service);
    vi.mocked(window.fetch).mockResolvedValue(
      makeJsonResponse(401, {
        message: 'Bad credentials',
        documentation_url: 'https://docs.github.com',
      }),
    );

    await expect(service.getCurrentUser()).rejects.toThrow(GITHUB_TOKEN_INVALID_ERROR);
  });

  it('直连 GitHub 401 映射为 GITHUB_TOKEN_INVALID_ERROR', async () => {
    const service = new GitHubApiService('token');
    vi.mocked(window.fetch).mockResolvedValue(
      makeJsonResponse(401, { message: 'Bad credentials' }),
    );

    await expect(service.getCurrentUser()).rejects.toThrow(GITHUB_TOKEN_INVALID_ERROR);
    expect(window.fetch).toHaveBeenCalledWith('https://api.github.com/user', expect.anything());
  });
});

describe('GitHubApiService.makeRequest 请求超时（issue #523）', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('连接挂起时超时中止并重试，最终抛出超时错误而不是永远等待', async () => {
    vi.useFakeTimers();
    const hangFetch = vi.fn(
      (_url: unknown, init?: RequestInit): Promise<Response> =>
        new Promise((_, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('The operation was aborted.', 'AbortError')),
          );
        }),
    );
    vi.stubGlobal('fetch', hangFetch);
    const service = new GitHubApiService('token');

    const assertion = expect(service.getCurrentUser()).rejects.toThrow(
      'GitHub API request timed out after 30000ms',
    );
    // 4 次尝试（每次 30s 超时）+ 3 次退避（1s/2s/4s）
    await vi.advanceTimersByTimeAsync(30_000 + 1_000 + 30_000 + 2_000 + 30_000 + 4_000 + 30_000);
    await assertion;
    expect(hangFetch).toHaveBeenCalledTimes(4);
  });

  it('非幂等请求（POST）超时后不重试，直接抛出超时错误', async () => {
    vi.useFakeTimers();
    const hangFetch = vi.fn(
      (_url: unknown, init?: RequestInit): Promise<Response> =>
        new Promise((_, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('The operation was aborted.', 'AbortError')),
          );
        }),
    );
    vi.stubGlobal('fetch', hangFetch);
    const service = new GitHubApiService('token');
    const makeRequest = (
      service as unknown as {
        makeRequest: (endpoint: string, options: RequestInit) => Promise<unknown>;
      }
    ).makeRequest.bind(service);

    const assertion = expect(makeRequest('/gists', { method: 'POST', body: '{}' })).rejects.toThrow(
      'GitHub API request timed out after 30000ms',
    );
    await vi.advanceTimersByTimeAsync(30_001);
    await assertion;
    expect(hangFetch).toHaveBeenCalledTimes(1);
  });

  it('安全读请求响应体停滞时重试，下一次尝试成功', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const fetchMock = vi.fn((_url: unknown, init?: RequestInit): Promise<Response> => {
      calls += 1;
      const attempt = calls;
      return Promise.resolve({
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: { get: () => null },
        json: () =>
          attempt === 1
            ? new Promise((_, reject) => {
                init?.signal?.addEventListener('abort', () =>
                  reject(new DOMException('The operation was aborted.', 'AbortError')),
                );
              })
            : Promise.resolve({ login: 'octocat' }),
      } as unknown as Response);
    });
    vi.stubGlobal('fetch', fetchMock);
    const service = new GitHubApiService('token');

    const promise = service.getCurrentUser();
    // 首次响应体 30s 超时 + 1s 退避后第二次尝试返回有效 JSON
    await vi.advanceTimersByTimeAsync(31_000);
    await expect(promise).resolves.toMatchObject({ login: 'octocat' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('代理 401 响应体读取超时时抛超时错误，而不是 token 无效', async () => {
    vi.useFakeTimers();
    const service = new GitHubApiService('token');
    (service as unknown as { backendUrl: string | null }).backendUrl = 'http://localhost:3000/api';
    const fetchMock = vi.fn((_url: unknown, init?: RequestInit): Promise<Response> =>
      Promise.resolve({
        ok: false,
        status: 401,
        statusText: 'Unauthorized',
        headers: { get: () => null },
        json: () =>
          new Promise((_, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('The operation was aborted.', 'AbortError')),
            );
          }),
      } as unknown as Response),
    );
    vi.stubGlobal('fetch', fetchMock);

    const assertion = expect(service.getCurrentUser()).rejects.toThrow(
      'GitHub API request timed out after 30000ms',
    );
    await vi.advanceTimersByTimeAsync(30_001);
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('超过批次总预算后跳过剩余仓库并保留已完成结果', async () => {
    vi.useFakeTimers();
    const service = new GitHubApiService('token');
    const pageStub = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 11 * 60_000));
      return { releases: [], hasMore: false };
    });
    (
      service as unknown as { getRepositoryReleasesPage: typeof pageStub }
    ).getRepositoryReleasesPage = pageStub;

    const repos = Array.from({ length: 4 }, (_, i) => ({
      ...makeRepository(i + 1, `owner/repo${i + 1}`),
      has_fetched_releases: true,
      last_release_fetch_time: '2026-01-01T00:00:00.000Z',
    }));

    const promise = service.getMultipleRepositoryReleases(repos);
    // 3 个并发 worker 各耗时 11 分钟（超过 10 分钟批次预算），第 4 个仓库被跳过
    await vi.advanceTimersByTimeAsync(11 * 60_000 + 500);
    const result = await promise;

    expect(result.failedRepos).toHaveLength(1);
    expect(result.failedRepos[0].error).toContain('刷新批次');
    expect(result.releases).toHaveLength(0);
  });
});

describe('GitHubApiService 403 warn 去重', () => {
  const make403Response = (headers: Record<string, string>, body: unknown): Response =>
    ({
      ok: false,
      status: 403,
      statusText: 'Forbidden',
      headers: { get: (name: string) => headers[name] ?? null },
      json: async () => body,
      clone() {
        return this as unknown as Response;
      },
    }) as unknown as Response;

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    __reset403WarnStateForTest();
  });

  it('同一端点的重复通用 403 只 warn 一次，后续降级 debug，且仍正常抛错', async () => {
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => make403Response({}, { message: 'forbidden' })),
    );
    const service = new GitHubApiService('token');

    await expect(service.getCurrentUser()).rejects.toThrow('GitHub API error: 403 Forbidden');
    await expect(service.getCurrentUser()).rejects.toThrow('GitHub API error: 403 Forbidden');

    const failedWarns = warnSpy.mock.calls.filter(([, message]) => message === 'forbidden');
    const failedDebugs = debugSpy.mock.calls.filter(
      ([, message]) => message === 'forbidden (deduplicated)',
    );
    expect(failedWarns).toHaveLength(1);
    expect(failedDebugs).toHaveLength(1);
  });

  it('rate-limit 403 与 token-permission 403 同样按端点去重', async () => {
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => {});
    const service = new GitHubApiService('token');

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        make403Response({ 'X-RateLimit-Remaining': '0' }, { message: 'rate limit' }),
      ),
    );
    await expect(service.getCurrentUser()).rejects.toThrow(/rate limit exceeded/);
    await expect(service.getCurrentUser()).rejects.toThrow(/rate limit exceeded/);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        make403Response({}, { message: 'Resource not accessible by personal access token' }),
      ),
    );
    await expect(service.getCurrentUser()).rejects.toThrow(/not accessible/);
    await expect(service.getCurrentUser()).rejects.toThrow(/not accessible/);

    const rateLimitWarns = warnSpy.mock.calls.filter(
      ([, message]) => message === 'API request failed: rate limit exceeded',
    );
    const rateLimitDebugs = debugSpy.mock.calls.filter(
      ([, message]) => message === 'API request failed: rate limit exceeded (deduplicated)',
    );
    const permissionWarns = warnSpy.mock.calls.filter(
      ([, message]) => message === 'API request failed: token permission',
    );
    const permissionDebugs = debugSpy.mock.calls.filter(
      ([, message]) => message === 'API request failed: token permission (deduplicated)',
    );
    expect(rateLimitWarns).toHaveLength(1);
    expect(rateLimitDebugs).toHaveLength(1);
    expect(permissionWarns).toHaveLength(1);
    expect(permissionDebugs).toHaveLength(1);
  });

  it('去重键包含后端路由：直连与代理的同端点 403 各自 warn 一次', async () => {
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => make403Response({}, { message: 'forbidden' })),
    );
    const service = new GitHubApiService('token');

    await expect(service.getCurrentUser()).rejects.toThrow('GitHub API error: 403 Forbidden');

    (service as unknown as { backendUrl: string | null }).backendUrl = 'http://localhost:3000/api';
    await expect(service.getCurrentUser()).rejects.toThrow('GitHub API error: 403 Forbidden');

    const failedWarns = warnSpy.mock.calls.filter(([, message]) => message === 'forbidden');
    expect(failedWarns).toHaveLength(2);
  });

  it('会话级去重跨实例生效：相同凭据的不同实例只 warn 一次', async () => {
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => make403Response({}, { message: 'forbidden' })),
    );

    await expect(new GitHubApiService('session-token').getCurrentUser()).rejects.toThrow(
      'GitHub API error: 403 Forbidden',
    );
    await expect(new GitHubApiService('session-token').getCurrentUser()).rejects.toThrow(
      'GitHub API error: 403 Forbidden',
    );

    expect(warnSpy.mock.calls.filter(([, message]) => message === 'forbidden')).toHaveLength(1);
    expect(
      debugSpy.mock.calls.filter(([, message]) => message === 'forbidden (deduplicated)'),
    ).toHaveLength(1);
  });
});

describe('GitHubApiService search 端点限流隔离', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('核心桶剩余量低时 search 请求仍立即发出，不等待核心桶重置', async () => {
    vi.useFakeTimers();
    const reset = Math.floor(Date.now() / 1000) + 3600;
    const jsonResponse = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'X-RateLimit-Remaining': '1', 'X-RateLimit-Reset': String(reset) },
      });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ login: 'me' }))
      .mockResolvedValueOnce(jsonResponse({ total_count: 0, items: [] }));
    vi.stubGlobal('fetch', fetchMock);
    const service = new GitHubApiService('token');

    await service.getCurrentUser();
    // 旧实现会因核心桶 remaining=1 在 search 请求前等待约 1 小时
    await service.searchRepositoriesRaw('terminal file manager', 25);

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('search 403 remaining=0 时使用当前响应的 X-RateLimit-Reset', async () => {
    const searchReset = Math.floor(Date.now() / 1000) + 1234;
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ message: 'rate limit' }), {
          status: 403,
          headers: { 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': String(searchReset) },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const service = new GitHubApiService('token');

    const expected = new Date(searchReset * 1000).toLocaleString();
    await expect(service.searchRepositoriesRaw('q', 25)).rejects.toThrow(expected);
  });

  it('search 403 缺少 X-RateLimit-Reset 时显示 unknown，不复用核心桶重置时间', async () => {
    const coreReset = Math.floor(Date.now() / 1000) + 3600;
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ login: 'me' }), {
          status: 200,
          headers: { 'X-RateLimit-Remaining': '4999', 'X-RateLimit-Reset': String(coreReset) },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'rate limit' }), {
          status: 403,
          headers: { 'X-RateLimit-Remaining': '0' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);
    const service = new GitHubApiService('token');

    await service.getCurrentUser();
    await expect(service.searchRepositoriesRaw('q', 25)).rejects.toThrow('Resets at unknown');
  });

  it('search 响应低剩余量/未来重置不污染核心桶：后续核心请求立即发出', async () => {
    vi.useFakeTimers();
    const futureReset = Math.floor(Date.now() / 1000) + 3600;
    const coreOk = () =>
      new Response(JSON.stringify({ login: 'me' }), {
        status: 200,
        headers: {
          'X-RateLimit-Remaining': '4999',
          'X-RateLimit-Reset': String(Math.floor(Date.now() / 1000) + 60),
        },
      });
    const searchLow = () =>
      new Response(JSON.stringify({ total_count: 0, items: [] }), {
        status: 200,
        headers: { 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': String(futureReset) },
      });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(coreOk())
      .mockResolvedValueOnce(searchLow())
      .mockResolvedValueOnce(coreOk());
    vi.stubGlobal('fetch', fetchMock);
    const service = new GitHubApiService('token');

    await service.getCurrentUser();
    await service.searchRepositoriesRaw('q', 25);
    // 若 search 的低剩余量/未来重置写进核心桶，这里会等待约 1 小时
    await service.getCurrentUser();

    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('所有 /search/* 调用共享同一 token 的节流时间轴', async () => {
    vi.useFakeTimers();
    __setGithubSearchPacingForTest(2100);
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ total_count: 0, items: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const service = new GitHubApiService('token');

    const rawSearch = service.searchRepositoriesRaw('terminal file manager', 25);
    const issueSearch = service.searchRepositoryIssues('owner', 'repo', ['crash']);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2100);
    await Promise.all([rawSearch, issueSearch]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('GitHubApiService.graphqlFetchRepositoryReadmes', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const encodeBase64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');

  it('batches up to 32 repos per POST /graphql call and resolves standard README variants with zero REST calls', async () => {
    vi.useFakeTimers();
    const fullNames = Array.from({ length: 40 }, (_, i) => `org${i}/repo-${i}`);
    let graphqlCalls = 0;
    let restCalls = 0;
    const chunkSizes: number[] = [];

    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const pathname = new URL(String(input)).pathname;
      if (pathname === '/graphql' && init?.method === 'POST') {
        graphqlCalls++;
        const parsed = JSON.parse(String(init.body)) as { query: string };
        const aliases = [
          ...parsed.query.matchAll(/\ba(\d+): repository\(owner: "([^"]+)", name: "([^"]+)"\)/g),
        ];
        chunkSizes.push(aliases.length);
        const data: Record<string, unknown> = {};
        for (const [, idxStr, owner, name] of aliases) {
          const idx = Number(idxStr);
          const repoNum = Number(name.replace('repo-', ''));
          const variant = repoNum % 5;
          data[`a${idx}`] = {
            readmeMd: variant === 0 ? { text: `# MD ${owner}/${name}` } : null,
            readmeLowerMd: variant === 1 ? { text: `# lower ${owner}/${name}` } : null,
            readmeUpperMd: variant === 2 ? { text: `# UPPER ${owner}/${name}` } : null,
            readmeRst: variant === 3 ? { text: `RST ${owner}/${name}` } : null,
            readmePlain: variant === 4 ? { text: `PLAIN ${owner}/${name}` } : null,
            rootTree: { entries: [{ name: 'package.json', type: 'blob' }] },
          };
        }
        return new Response(JSON.stringify({ data }), { status: 200 });
      }
      restCalls++;
      return new Response(JSON.stringify({}), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const service = new GitHubApiService('test-token');
    const pending = service.graphqlFetchRepositoryReadmes(fullNames, { batchSize: 64 });
    await vi.advanceTimersByTimeAsync(200);
    const result = await pending;

    expect(graphqlCalls).toBe(2);
    expect(chunkSizes).toEqual([32, 8]);
    expect(restCalls).toBe(0);
    expect(result.get('org0/repo-0')).toBe('# MD org0/repo-0');
    expect(result.get('org1/repo-1')).toBe('# lower org1/repo-1');
    expect(result.get('org2/repo-2')).toBe('# UPPER org2/repo-2');
    expect(result.get('org3/repo-3')).toBe('RST org3/repo-3');
    expect(result.get('org4/repo-4')).toBe('PLAIN org4/repo-4');
    expect(result.size).toBe(40);
  });

  it('skips REST fallback when GraphQL rootTree confirms no README exists, and falls back only for non-standard README names with max concurrency 5', async () => {
    const fullNames = [
      'org/no-readme',
      'org/empty-repo',
      'org/readme-dir-only',
      ...Array.from({ length: 7 }, (_, i) => `org/custom-${i}`),
    ];

    let activeRest = 0;
    let maxRestConcurrency = 0;
    const restPaths: string[] = [];

    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const pathname = new URL(String(input)).pathname;
      if (pathname === '/graphql' && init?.method === 'POST') {
        const data: Record<string, unknown> = {
          a0: {
            readmeMd: null,
            readmeLowerMd: null,
            readmeUpperMd: null,
            readmeRst: null,
            readmePlain: null,
            rootTree: {
              entries: [
                { name: 'src', type: 'tree' },
                { name: 'package.json', type: 'blob' },
              ],
            },
          },
          a1: {
            readmeMd: null,
            readmeLowerMd: null,
            readmeUpperMd: null,
            readmeRst: null,
            readmePlain: null,
            rootTree: null,
          },
          a2: {
            readmeMd: null,
            readmeLowerMd: null,
            readmeUpperMd: null,
            readmeRst: null,
            readmePlain: null,
            rootTree: { entries: [{ name: 'README', type: 'tree' }] },
          },
        };
        for (let i = 0; i < 7; i++) {
          data[`a${i + 3}`] = {
            readmeMd: null,
            readmeLowerMd: null,
            readmeUpperMd: null,
            readmeRst: null,
            readmePlain: null,
            rootTree: { entries: [{ name: 'Readme.markdown', type: 'blob' }] },
          };
        }
        return new Response(JSON.stringify({ data }), { status: 200 });
      }

      restPaths.push(pathname);
      activeRest++;
      maxRestConcurrency = Math.max(maxRestConcurrency, activeRest);
      await new Promise((resolve) => setTimeout(resolve, 10));
      activeRest--;
      return new Response(
        JSON.stringify({
          content: encodeBase64(`REST fallback for ${pathname}`),
          encoding: 'base64',
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const service = new GitHubApiService('test-token');
    const result = await service.graphqlFetchRepositoryReadmes(fullNames);

    expect(result.get('org/no-readme')).toBe('');
    expect(result.get('org/empty-repo')).toBe('');
    expect(result.get('org/readme-dir-only')).toBe('');
    expect(restPaths).toHaveLength(7);
    expect(maxRestConcurrency).toBeLessThanOrEqual(5);
    expect(result.get('org/custom-0')).toBe('REST fallback for /repos/org/custom-0/readme');
  });

  it('falls back to REST when canUseGraphQL() is false or when GraphQL batch fails', async () => {
    const restCalls: string[] = [];
    const graphqlCalls: number[] = [];

    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const pathname = new URL(String(input)).pathname;
      if (pathname === '/graphql' && init?.method === 'POST') {
        graphqlCalls.push(1);
        return new Response(JSON.stringify({ errors: [{ message: 'GraphQL down' }] }), {
          status: 200,
        });
      }
      restCalls.push(pathname);
      return new Response(
        JSON.stringify({
          content: encodeBase64(`REST ${pathname}`),
          encoding: 'base64',
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    // Case 1: unauthenticated (canUseGraphQL() === false)
    const unauthService = new GitHubApiService('');
    expect(unauthService.canUseGraphQL()).toBe(false);
    const unauthResult = await unauthService.graphqlFetchRepositoryReadmes(['a/b', 'c/d']);
    expect(graphqlCalls).toHaveLength(0);
    expect(restCalls).toEqual(['/repos/a/b/readme', '/repos/c/d/readme']);
    expect(unauthResult.get('a/b')).toBe('REST /repos/a/b/readme');

    // Case 2: authenticated but GraphQL returns empty data / error
    restCalls.length = 0;
    const authService = new GitHubApiService('test-token');
    const fallbackResult = await authService.graphqlFetchRepositoryReadmes(['e/f']);
    expect(graphqlCalls).toHaveLength(1);
    expect(restCalls).toEqual(['/repos/e/f/readme']);
    expect(fallbackResult.get('e/f')).toBe('REST /repos/e/f/readme');
  });

  it('honors AbortSignal during GraphQL pacing and REST fallback, throwing Aborted immediately', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const fullNames = Array.from({ length: 40 }, (_, i) => `org/repo-${i}`);
    let graphqlCalls = 0;

    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const pathname = new URL(String(input)).pathname;
      if (pathname === '/graphql' && init?.method === 'POST') {
        graphqlCalls++;
        const data: Record<string, unknown> = {};
        for (let i = 0; i < 32; i++) {
          data[`a${i}`] = {
            readmeMd: { text: `# ${i}` },
            readmeLowerMd: null,
            readmeUpperMd: null,
            readmeRst: null,
            readmePlain: null,
            rootTree: { entries: [] },
          };
        }
        return new Response(JSON.stringify({ data }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const service = new GitHubApiService('test-token');
    const promise = service.graphqlFetchRepositoryReadmes(fullNames, { signal: controller.signal });
    // Chunk 1 finishes and enters 150ms pacing delay; abort during pacing
    await Promise.resolve();
    await Promise.resolve();
    controller.abort();
    await expect(promise).rejects.toThrow('Aborted');
    expect(graphqlCalls).toBe(1);
  });

  it('queues REST fallback for partial GraphQL node errors (non-NOT_FOUND) while keeping empty string for NOT_FOUND', async () => {
    const restPaths: string[] = [];

    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const pathname = new URL(String(input)).pathname;
      if (pathname === '/graphql' && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            data: {
              a0: null,
              a1: {
                readmeMd: null,
                readmeLowerMd: null,
                readmeUpperMd: null,
                readmeRst: null,
                readmePlain: null,
                rootTree: null,
              },
              a2: null,
            },
            errors: [
              { type: 'RATE_LIMITED', path: ['a0'], message: 'API rate limit' },
              { type: 'TIMEOUT', path: ['a1', 'rootTree'], message: 'Timeout on rootTree' },
              { type: 'NOT_FOUND', path: ['a2'], message: 'Could not resolve to a Repository' },
            ],
          }),
          { status: 200 },
        );
      }
      restPaths.push(pathname);
      return new Response(
        JSON.stringify({
          content: encodeBase64(`REST fallback for ${pathname}`),
          encoding: 'base64',
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const service = new GitHubApiService('test-token');
    const result = await service.graphqlFetchRepositoryReadmes([
      'org/rate-limited',
      'org/tree-timeout',
      'org/missing-repo',
    ]);

    expect(restPaths).toEqual(['/repos/org/rate-limited/readme', '/repos/org/tree-timeout/readme']);
    expect(result.get('org/rate-limited')).toBe('REST fallback for /repos/org/rate-limited/readme');
    expect(result.get('org/tree-timeout')).toBe('REST fallback for /repos/org/tree-timeout/readme');
    expect(result.get('org/missing-repo')).toBe('');
  });
});

describe('GitHubApiService GraphQL release pre-filter & bounded pagination', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const makeGraphqlReleaseNode = (
    id: number,
    publishedAt: string,
    overrides: Partial<{
      tagName: string;
      name: string | null;
      description: string | null;
      updatedAt: string;
      isDraft: boolean;
      isPrerelease: boolean;
      assets: Array<{ name: string; size: number; updatedAt: string }>;
      totalCount: number;
    }> = {},
  ) => {
    const assets = overrides.assets ?? [
      { name: 'app.dmg', size: 1000, updatedAt: '2026-01-01T00:00:00Z' },
    ];
    return {
      databaseId: id,
      tagName: overrides.tagName ?? `v${id}`,
      name: overrides.name !== undefined ? overrides.name : `Release ${id}`,
      description: overrides.description !== undefined ? overrides.description : null,
      publishedAt,
      updatedAt: overrides.updatedAt ?? publishedAt,
      isDraft: overrides.isDraft ?? false,
      isPrerelease: overrides.isPrerelease ?? false,
      releaseAssets: {
        totalCount: overrides.totalCount ?? assets.length,
        nodes: assets,
      },
    };
  };

  it('skips REST calls for unchanged synced repos and hydrates only repos with new releases or changed latest assets', async () => {
    const unchangedRepo = makeRepository(1, 'owner/unchanged', {
      has_fetched_releases: true,
      last_release_fetch_time: '2026-01-05T00:00:00.000Z',
    });
    const newReleaseRepo = makeRepository(2, 'owner/has-new', {
      has_fetched_releases: true,
      last_release_fetch_time: '2026-01-05T00:00:00.000Z',
    });
    const changedAssetRepo = makeRepository(3, 'owner/changed-asset', {
      has_fetched_releases: true,
      last_release_fetch_time: '2026-01-05T00:00:00.000Z',
    });

    const localUnchanged = makeRelease(10, '2026-01-03T00:00:00.000Z', {
      repository: { id: 1, full_name: 'owner/unchanged', name: 'unchanged' },
    });
    const localHasNew = makeRelease(20, '2026-01-03T00:00:00.000Z', {
      repository: { id: 2, full_name: 'owner/has-new', name: 'has-new' },
    });
    const localChangedAsset = makeRelease(30, '2026-01-03T00:00:00.000Z', {
      repository: { id: 3, full_name: 'owner/changed-asset', name: 'changed-asset' },
    });

    const graphqlCalls: string[] = [];
    const restPaths: string[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const pathname = new URL(String(input)).pathname;
        if (pathname === '/graphql' && init?.method === 'POST') {
          graphqlCalls.push(String(init.body ?? ''));
          return new Response(
            JSON.stringify({
              data: {
                a0: {
                  latestRelease: makeGraphqlReleaseNode(10, '2026-01-03T00:00:00Z'),
                  releases: { nodes: [makeGraphqlReleaseNode(10, '2026-01-03T00:00:00Z')] },
                },
                a1: {
                  latestRelease: makeGraphqlReleaseNode(21, '2026-01-06T00:00:00Z'),
                  releases: {
                    nodes: [
                      makeGraphqlReleaseNode(21, '2026-01-06T00:00:00Z'),
                      makeGraphqlReleaseNode(20, '2026-01-03T00:00:00Z'),
                    ],
                  },
                },
                a2: {
                  latestRelease: makeGraphqlReleaseNode(30, '2026-01-03T00:00:00Z', {
                    assets: [{ name: 'app.dmg', size: 2048, updatedAt: '2026-01-06T12:00:00Z' }],
                  }),
                  releases: {
                    nodes: [
                      makeGraphqlReleaseNode(30, '2026-01-03T00:00:00Z', {
                        assets: [
                          { name: 'app.dmg', size: 2048, updatedAt: '2026-01-06T12:00:00Z' },
                        ],
                      }),
                    ],
                  },
                },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }

        restPaths.push(pathname);
        if (pathname === '/repos/owner/has-new/releases') {
          return new Response(
            JSON.stringify([
              {
                id: 21,
                tag_name: 'v21',
                name: 'Release 21',
                body: 'new notes',
                published_at: '2026-01-06T00:00:00Z',
                html_url: 'https://github.com/owner/has-new/releases/tag/v21',
                zipball_url: 'https://api.github.com/repos/owner/has-new/zipball/v21',
                tarball_url: 'https://api.github.com/repos/owner/has-new/tarball/v21',
                prerelease: false,
                draft: false,
                assets: [
                  {
                    id: 921,
                    name: 'app.dmg',
                    size: 1000,
                    download_count: 1,
                    browser_download_url: 'https://example.com/21',
                    content_type: 'application/octet-stream',
                    created_at: '2026-01-06T00:00:00Z',
                    updated_at: '2026-01-06T00:00:00Z',
                  },
                ],
              },
              {
                id: 20,
                tag_name: 'v20',
                name: 'Release 20',
                body: '',
                published_at: '2026-01-03T00:00:00Z',
                html_url: 'https://github.com/owner/has-new/releases/tag/v20',
                prerelease: false,
                draft: false,
                assets: [],
              },
            ]),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (pathname === '/repos/owner/changed-asset/releases') {
          return new Response(
            JSON.stringify([
              {
                id: 30,
                tag_name: 'v30',
                name: 'Release 30',
                body: '',
                published_at: '2026-01-03T00:00:00Z',
                html_url: 'https://github.com/owner/changed-asset/releases/tag/v30',
                zipball_url: 'https://api.github.com/repos/owner/changed-asset/zipball/v30',
                tarball_url: 'https://api.github.com/repos/owner/changed-asset/tarball/v30',
                prerelease: false,
                draft: false,
                assets: [
                  {
                    id: 930,
                    name: 'app.dmg',
                    size: 2048,
                    download_count: 2,
                    browser_download_url: 'https://example.com/30',
                    content_type: 'application/octet-stream',
                    created_at: '2026-01-01T00:00:00Z',
                    updated_at: '2026-01-06T12:00:00Z',
                  },
                ],
              },
            ]),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        throw new Error(`Unexpected REST path: ${pathname}`);
      }),
    );

    const service = new GitHubApiService('token');
    const localLatestReleasesByRepo = new Map([
      ['owner/unchanged', localUnchanged],
      ['owner/has-new', localHasNew],
      ['owner/changed-asset', localChangedAsset],
    ]);

    const result = await service.getMultipleRepositoryReleases(
      [unchangedRepo, newReleaseRepo, changedAssetRepo],
      { includePreRelease: true, refreshExistingAssets: true, localLatestReleasesByRepo },
    );

    expect(graphqlCalls).toHaveLength(1);
    expect(restPaths).toEqual([
      '/repos/owner/has-new/releases',
      '/repos/owner/changed-asset/releases',
    ]);
    expect(result.failedRepos).toEqual([]);
    expect(result.releases.map((r) => r.id)).toEqual([21]);
    expect(result.releases[0].assets[0].id).toBe(921);
    expect(result.releases[0].zipball_url).toBe(
      'https://api.github.com/repos/owner/has-new/zipball/v21',
    );
    expect(result.latestReleases?.map((r) => r.id).sort((a, b) => a - b)).toEqual([21, 30]);
    const hydratedChanged = result.latestReleases?.find((r) => r.id === 30);
    expect(hydratedChanged?.assets[0].id).toBe(930);
    expect(hydratedChanged?.assets[0].size).toBe(2048);
  });

  it('skips REST calls for newly subscribed repos with zero published releases in GraphQL', async () => {
    const emptyNewRepo = makeRepository(1, 'owner/no-releases', { has_fetched_releases: false });
    const activeNewRepo = makeRepository(2, 'owner/active-new', { has_fetched_releases: false });
    const restPaths: string[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const pathname = new URL(String(input)).pathname;
        if (pathname === '/graphql' && init?.method === 'POST') {
          return new Response(
            JSON.stringify({
              data: {
                a0: { latestRelease: null, releases: { nodes: [] } },
                a1: {
                  latestRelease: makeGraphqlReleaseNode(201, '2026-01-05T00:00:00Z'),
                  releases: { nodes: [makeGraphqlReleaseNode(201, '2026-01-05T00:00:00Z')] },
                },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        restPaths.push(pathname);
        return new Response(
          JSON.stringify([
            {
              id: 201,
              tag_name: 'v201',
              name: 'Release 201',
              body: 'hello',
              published_at: '2026-01-05T00:00:00Z',
              html_url: 'https://github.com/owner/active-new/releases/tag/v201',
              prerelease: false,
              draft: false,
              assets: [],
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );

    const service = new GitHubApiService('token');
    const result = await service.getMultipleRepositoryReleases([emptyNewRepo, activeNewRepo], {
      includePreRelease: true,
      refreshExistingAssets: true,
    });

    expect(restPaths).toEqual(['/repos/owner/active-new/releases']);
    expect(result.releases.map((r) => r.id)).toEqual([201]);
    expect(result.failedRepos).toEqual([]);
  });

  it('detects latest stable release changes via GraphQL latestRelease when includePreRelease is false and caps REST pre-release scan at 5 pages', async () => {
    const stableChangedRepo = makeRepository(1, 'owner/stable-changed', {
      has_fetched_releases: true,
      last_release_fetch_time: '2026-01-25T00:00:00.000Z',
    });
    const allPrereleaseRepo = makeRepository(2, 'owner/only-prereleases', {
      has_fetched_releases: true,
      last_release_fetch_time: '2026-01-25T00:00:00.000Z',
    });

    const localStable = makeRelease(50, '2026-01-05T00:00:00.000Z', {
      body: 'old notes',
      repository: { id: 1, full_name: 'owner/stable-changed', name: 'stable-changed' },
    });

    const prereleaseNodes = Array.from({ length: 10 }, (_, i) =>
      makeGraphqlReleaseNode(100 + i, `2026-01-${String(20 - i).padStart(2, '0')}T00:00:00Z`, {
        isPrerelease: true,
      }),
    );

    let stableChangedPages = 0;
    let onlyPrereleasePages = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        if (url.pathname === '/graphql' && init?.method === 'POST') {
          return new Response(
            JSON.stringify({
              data: {
                a0: {
                  // Top 10 are prereleases, but latestRelease (stable) has updated description!
                  latestRelease: makeGraphqlReleaseNode(50, '2026-01-05T00:00:00Z', {
                    description: 'updated notes',
                  }),
                  releases: { nodes: prereleaseNodes },
                },
                a1: {
                  // Top 10 are all prereleases and latestRelease is null -> forces REST scan, which must stop at 5 pages
                  latestRelease: null,
                  releases: { nodes: prereleaseNodes },
                },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }

        if (url.pathname === '/repos/owner/stable-changed/releases') {
          stableChangedPages++;
          const page = Number(url.searchParams.get('page') ?? '1');
          if (page === 1) {
            return new Response(
              JSON.stringify(
                Array.from({ length: 10 }, (_, i) => ({
                  id: 100 + i,
                  tag_name: `v100-beta.${i}`,
                  name: `Beta ${i}`,
                  body: '',
                  published_at: `2026-01-${String(20 - i).padStart(2, '0')}T00:00:00Z`,
                  html_url: 'https://github.com/owner/stable-changed/releases',
                  prerelease: true,
                  draft: false,
                  assets: [],
                })),
              ),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(
            JSON.stringify([
              {
                id: 50,
                tag_name: 'v50',
                name: 'Release 50',
                body: 'updated notes',
                published_at: '2026-01-05T00:00:00Z',
                html_url: 'https://github.com/owner/stable-changed/releases/tag/v50',
                prerelease: false,
                draft: false,
                assets: [],
              },
            ]),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }

        if (url.pathname === '/repos/owner/only-prereleases/releases') {
          onlyPrereleasePages++;
          return new Response(
            JSON.stringify(
              Array.from({ length: 10 }, (_, i) => ({
                id: 500 + onlyPrereleasePages * 10 + i,
                tag_name: `v0-rc.${onlyPrereleasePages}.${i}`,
                name: `RC ${onlyPrereleasePages}.${i}`,
                body: '',
                published_at: '2026-01-01T00:00:00Z',
                html_url: 'https://github.com/owner/only-prereleases/releases',
                prerelease: true,
                draft: false,
                assets: [],
              })),
            ),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }

        throw new Error(`Unexpected path: ${url.pathname}`);
      }),
    );

    const service = new GitHubApiService('token');
    const result = await service.getMultipleRepositoryReleases(
      [stableChangedRepo, allPrereleaseRepo],
      {
        includePreRelease: false,
        refreshExistingAssets: true,
        localLatestReleasesByRepo: new Map([['owner/stable-changed', localStable]]),
      },
    );

    expect(stableChangedPages).toBe(2);
    expect(onlyPrereleasePages).toBe(5);
    expect(result.latestReleases?.map((r) => r.id)).toEqual([50]);
    expect(result.latestReleases?.[0].body).toBe('updated notes');
    expect(result.failedRepos).toEqual([]);
  });

  it('falls back cleanly to REST when GraphQL fails or canUseGraphQL() is false and isolates per-repo failures', async () => {
    const repoOk = makeRepository(1, 'owner/ok', {
      has_fetched_releases: true,
      last_release_fetch_time: '2026-01-02T00:00:00.000Z',
    });
    const repoFail = makeRepository(2, 'owner/broken', {
      has_fetched_releases: true,
      last_release_fetch_time: '2026-01-02T00:00:00.000Z',
    });

    // Case 1: GraphQL returns empty data -> falls back to REST and preserves failedRepos isolation
    const serviceWithToken = new GitHubApiService('token');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const pathname = new URL(String(input)).pathname;
        if (pathname === '/graphql' && init?.method === 'POST') {
          return new Response(
            JSON.stringify({ data: null, errors: [{ message: 'GraphQL unavailable' }] }),
            {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            },
          );
        }
        if (pathname === '/repos/owner/ok/releases') {
          return new Response(
            JSON.stringify([
              {
                id: 77,
                tag_name: 'v77',
                name: 'Release 77',
                body: '',
                published_at: '2026-01-03T00:00:00Z',
                html_url: 'https://github.com/owner/ok/releases/tag/v77',
                prerelease: false,
                draft: false,
                assets: [],
              },
            ]),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (pathname === '/repos/owner/broken/releases') {
          return new Response(JSON.stringify({ message: 'Not Found' }), {
            status: 404,
            statusText: 'Not Found',
            headers: { 'Content-Type': 'application/json' },
          });
        }
        throw new Error(`Unexpected path: ${pathname}`);
      }),
    );

    const fallbackResult = await serviceWithToken.getMultipleRepositoryReleases([repoOk, repoFail]);
    expect(fallbackResult.releases.map((r) => r.id)).toEqual([77]);
    expect(fallbackResult.failedRepos).toHaveLength(1);
    expect(fallbackResult.failedRepos[0].repoId).toBe(2);

    // Case 2: canUseGraphQL() === false (no token and no backendUrl) -> never calls /graphql
    let graphqlCalled = false;
    const serviceNoAuth = new GitHubApiService('');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const pathname = new URL(String(input)).pathname;
        if (pathname === '/graphql') {
          graphqlCalled = true;
          throw new Error('Should not call GraphQL when canUseGraphQL() is false');
        }
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );

    const noAuthResult = await serviceNoAuth.getMultipleRepositoryReleases([repoOk]);
    expect(graphqlCalled).toBe(false);
    expect(noAuthResult.releases).toEqual([]);
    expect(noAuthResult.failedRepos).toEqual([]);
  });

  it('self-heals a subscribed repo with stale has_fetched_releases and 0 local releases while skipping repos with 0 remote releases (Issue #712)', async () => {
    const staleEmptyLocalRepo = makeRepository(1, 'owner/stale-missing', {
      subscribed_to_releases: true,
      has_fetched_releases: true,
      last_release_fetch_time: '2026-02-01T00:00:00.000Z',
    });
    const trulyEmptyRepo = makeRepository(2, 'owner/truly-empty', {
      subscribed_to_releases: true,
      has_fetched_releases: true,
      last_release_fetch_time: '2026-02-01T00:00:00.000Z',
    });

    const restPaths: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        if (url.pathname === '/graphql' && init?.method === 'POST') {
          return new Response(
            JSON.stringify({
              data: {
                a0: {
                  latestRelease: makeGraphqlReleaseNode(301, '2026-01-15T00:00:00Z'),
                  releases: {
                    nodes: [
                      makeGraphqlReleaseNode(301, '2026-01-15T00:00:00Z'),
                      makeGraphqlReleaseNode(300, '2026-01-01T00:00:00Z'),
                    ],
                  },
                },
                a1: {
                  latestRelease: null,
                  releases: { nodes: [] },
                },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        restPaths.push(`${url.pathname}?${url.searchParams.toString()}`);
        return new Response(
          JSON.stringify([
            {
              id: 301,
              tag_name: 'v3.0.1',
              name: 'Release 301',
              body: 'latest',
              published_at: '2026-01-15T00:00:00Z',
              html_url: 'https://github.com/owner/stale-missing/releases/tag/v3.0.1',
              prerelease: false,
              draft: false,
              assets: [],
            },
            {
              id: 300,
              tag_name: 'v3.0.0',
              name: 'Release 300',
              body: 'older',
              published_at: '2026-01-01T00:00:00Z',
              html_url: 'https://github.com/owner/stale-missing/releases/tag/v3.0.0',
              prerelease: false,
              draft: false,
              assets: [],
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );

    const service = new GitHubApiService('token');
    const result = await service.getMultipleRepositoryReleases(
      [staleEmptyLocalRepo, trulyEmptyRepo],
      {
        includePreRelease: false,
        refreshExistingAssets: true,
        localLatestReleasesByRepo: new Map(),
        localReleaseIdsByRepo: new Map(),
      },
    );

    // Only stale-missing is hydrated (1 bounded page of 30); truly-empty makes 0 REST calls
    expect(restPaths).toEqual(['/repos/owner/stale-missing/releases?page=1&per_page=30']);
    expect(result.releases.map((r) => r.id)).toEqual([301, 300]);
    expect(result.latestReleases?.map((r) => r.id)).toEqual([301]);
    expect(result.failedRepos).toEqual([]);
  });

  it('backfills pre-existing prereleases when includePreRelease is enabled, while keeping healthy synced repos zero-REST (Issue #712)', async () => {
    const repoWithOlderPrerelease = makeRepository(1, 'owner/has-prerelease', {
      subscribed_to_releases: true,
      has_fetched_releases: true,
      last_release_fetch_time: '2026-02-01T00:00:00.000Z',
    });
    const healthySyncedRepo = makeRepository(2, 'owner/healthy-synced', {
      subscribed_to_releases: true,
      has_fetched_releases: true,
      last_release_fetch_time: '2026-02-01T00:00:00.000Z',
    });

    const localStable = makeRelease(401, '2026-01-20T00:00:00Z', {
      body: 'notes',
      repository: { id: 1, full_name: 'owner/has-prerelease', name: 'has-prerelease' },
    });
    const localHealthy = makeRelease(501, '2026-01-20T00:00:00Z', {
      body: 'notes',
      repository: { id: 2, full_name: 'owner/healthy-synced', name: 'healthy-synced' },
    });

    const restPaths: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        if (url.pathname === '/graphql' && init?.method === 'POST') {
          return new Response(
            JSON.stringify({
              data: {
                a0: {
                  latestRelease: makeGraphqlReleaseNode(401, '2026-01-20T00:00:00Z', {
                    description: 'notes',
                  }),
                  releases: {
                    nodes: [
                      makeGraphqlReleaseNode(401, '2026-01-20T00:00:00Z', { description: 'notes' }),
                      makeGraphqlReleaseNode(400, '2026-01-10T00:00:00Z', {
                        isPrerelease: true,
                        description: 'beta',
                      }),
                    ],
                  },
                },
                a1: {
                  latestRelease: makeGraphqlReleaseNode(501, '2026-01-20T00:00:00Z', {
                    description: 'notes',
                  }),
                  releases: {
                    nodes: [
                      makeGraphqlReleaseNode(501, '2026-01-20T00:00:00Z', { description: 'notes' }),
                    ],
                  },
                },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        restPaths.push(url.pathname);
        return new Response(
          JSON.stringify([
            {
              id: 401,
              tag_name: 'v401',
              name: 'Release 401',
              body: 'notes',
              published_at: '2026-01-20T00:00:00Z',
              html_url: 'https://github.com/owner/has-prerelease/releases/tag/v401',
              prerelease: false,
              draft: false,
              assets: [],
            },
            {
              id: 400,
              tag_name: 'v400-beta.1',
              name: 'Release 400',
              body: 'beta',
              published_at: '2026-01-10T00:00:00Z',
              html_url: 'https://github.com/owner/has-prerelease/releases/tag/v400-beta.1',
              prerelease: true,
              draft: false,
              assets: [],
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );

    const service = new GitHubApiService('token');
    const result = await service.getMultipleRepositoryReleases(
      [repoWithOlderPrerelease, healthySyncedRepo],
      {
        includePreRelease: true,
        refreshExistingAssets: true,
        localLatestReleasesByRepo: new Map([
          ['owner/has-prerelease', localStable],
          ['owner/healthy-synced', localHealthy],
        ]),
        localReleaseIdsByRepo: new Map([
          ['owner/has-prerelease', new Set([401])],
          ['owner/healthy-synced', new Set([501])],
        ]),
      },
    );

    // has-prerelease is missing prerelease 400 so it backfills; healthy-synced skips REST
    expect(restPaths).toEqual(['/repos/owner/has-prerelease/releases']);
    expect(result.releases.map((r) => r.id)).toEqual([401, 400]);
    expect(result.failedRepos).toEqual([]);
  });

  it('recovers missing prereleases on REST fallback path when includePreRelease is enabled (Issue #712)', async () => {
    const repo = makeRepository(1, 'owner/rest-prerelease', {
      subscribed_to_releases: true,
      has_fetched_releases: true,
      last_release_fetch_time: '2026-02-01T00:00:00.000Z',
    });
    const localStable = makeRelease(601, '2026-01-20T00:00:00Z', {
      repository: { id: 1, full_name: 'owner/rest-prerelease', name: 'rest-prerelease' },
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = new URL(String(input));
        if (url.pathname === '/repos/owner/rest-prerelease/releases') {
          return new Response(
            JSON.stringify([
              {
                id: 601,
                tag_name: 'v601',
                name: 'Release 601',
                body: '',
                published_at: '2026-01-20T00:00:00Z',
                html_url: 'https://github.com/owner/rest-prerelease/releases/tag/v601',
                prerelease: false,
                draft: false,
                assets: [],
              },
              {
                id: 600,
                tag_name: 'v600-rc.1',
                name: 'Release 600 RC',
                body: '',
                published_at: '2026-01-10T00:00:00Z',
                html_url: 'https://github.com/owner/rest-prerelease/releases/tag/v600-rc.1',
                prerelease: true,
                draft: false,
                assets: [],
              },
            ]),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        throw new Error(`Unexpected path: ${url.pathname}`);
      }),
    );

    // Empty token -> canUseGraphQL() is false -> REST fallback path
    const service = new GitHubApiService('');
    const result = await service.getMultipleRepositoryReleases([repo], {
      includePreRelease: true,
      refreshExistingAssets: true,
      localLatestReleasesByRepo: new Map([['owner/rest-prerelease', localStable]]),
      localReleaseIdsByRepo: new Map([['owner/rest-prerelease', new Set([601])]]),
    });

    expect(result.releases.map((r) => r.id)).toEqual([600]);
    expect(result.latestReleases?.map((r) => r.id)).toEqual([601]);
    expect(result.failedRepos).toEqual([]);
  });

  it('reports real-time preflight, hydrating, and finalizing progress via onProgress', async () => {
    const repoA = {
      id: 701,
      name: 'alpha',
      full_name: 'owner/alpha',
      owner: { login: 'owner', avatar_url: '' },
    } as Repository;
    const repoB = {
      id: 702,
      name: 'beta',
      full_name: 'owner/beta',
      owner: { login: 'owner', avatar_url: '' },
    } as Repository;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = new URL(typeof input === 'string' ? input : input.toString());
        if (url.pathname === '/repos/owner/alpha/releases') {
          return new Response(
            JSON.stringify([
              {
                id: 7001,
                tag_name: 'v1.0.0',
                name: 'Alpha v1',
                body: '',
                published_at: '2026-01-10T00:00:00Z',
                html_url: 'https://github.com/owner/alpha/releases/tag/v1.0.0',
                prerelease: false,
                draft: false,
                assets: [],
              },
            ]),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.pathname === '/repos/owner/beta/releases') {
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        throw new Error(`Unexpected path: ${url.pathname}`);
      }),
    );

    const progressEvents: Array<{
      stage: string;
      completed: number;
      total: number;
      currentRepo?: string;
      foundCount: number;
    }> = [];
    const service = new GitHubApiService('');
    await service.getMultipleRepositoryReleases([repoA, repoB], {
      onProgress: (progress) => {
        progressEvents.push({ ...progress });
      },
    });

    expect(progressEvents.length).toBeGreaterThanOrEqual(3);
    expect(
      progressEvents.some((e) => e.stage === 'hydrating' && e.currentRepo === 'owner/alpha'),
    ).toBe(true);
    const lastEvent = progressEvents[progressEvents.length - 1];
    expect(lastEvent.stage).toBe('finalizing');
    expect(lastEvent.completed).toBe(2);
    expect(lastEvent.total).toBe(2);
    expect(lastEvent.foundCount).toBe(1);
  });
});

describe('GitHubApiService write methods AbortSignal support', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('rejects immediately without calling fetch when AbortSignal is already aborted', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const service = new GitHubApiService('token');
    const controller = new AbortController();
    controller.abort();

    await expect(
      service.unstarRepository('owner', 'repo', controller.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
    await expect(service.starRepository('owner', 'repo', controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    await expect(
      service.syncFork('owner', 'repo', 'main', controller.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('aborts in-flight unstarRepository, starRepository, and syncFork requests when signal aborts', async () => {
    const observedSignals: AbortSignal[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((_input: string | URL, init?: RequestInit) => {
        const reqSignal = init?.signal as AbortSignal;
        observedSignals.push(reqSignal);
        return new Promise<Response>((_resolve, reject) => {
          if (reqSignal?.aborted) {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
            return;
          }
          reqSignal?.addEventListener(
            'abort',
            () => {
              reject(new DOMException('The operation was aborted.', 'AbortError'));
            },
            { once: true },
          );
        });
      }),
    );

    const service = new GitHubApiService('token');

    for (const invoke of [
      (signal: AbortSignal) => service.unstarRepository('owner', 'repo', signal),
      (signal: AbortSignal) => service.starRepository('owner', 'repo', signal),
      (signal: AbortSignal) => service.syncFork('owner', 'repo', 'main', signal),
    ]) {
      const controller = new AbortController();
      const promise = invoke(controller.signal);
      controller.abort();
      const rejected = await promise.then(
        () => null,
        (err: unknown) => err,
      );
      expect(isAbortError(rejected)).toBe(true);
    }

    expect(observedSignals).toHaveLength(3);
    expect(observedSignals.every((s) => s.aborted)).toBe(true);
  });
});

describe('GitHubApiService discovery search methods', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const makeSearchResponse = (repos: Repository[], totalCount = 100) => ({
    total_count: totalCount,
    items: repos,
  });

  it('getHotReleaseRepositories builds updated-desc query, maps ranks, channel, and pagination', async () => {
    const service = new GitHubApiService('token');
    const repos = [makeRepository(1, 'owner/hot-1'), makeRepository(2, 'owner/hot-2')];
    const makeRequestSpy = vi
      .spyOn(
        service as unknown as {
          makeRequest: (
            endpoint: string,
            options?: unknown,
            signal?: AbortSignal,
          ) => Promise<unknown>;
        },
        'makeRequest',
      )
      .mockResolvedValueOnce(makeSearchResponse(repos, 42));

    const result = await service.getHotReleaseRepositories('Macos', 2, 2);

    const [endpoint] = makeRequestSpy.mock.calls[0] ?? [];
    const parsed = new URL(`https://api.github.com${endpoint}`);
    expect(parsed.pathname).toBe('/search/repositories');
    expect(parsed.searchParams.get('q')).toMatch(
      /^stars:>10 archived:false pushed:>=\d{4}-\d{2}-\d{2} macos OR mac OR osx$/,
    );
    expect(parsed.searchParams.get('sort')).toBe('updated');
    expect(parsed.searchParams.get('order')).toBe('desc');
    expect(parsed.searchParams.get('per_page')).toBe('2');
    expect(parsed.searchParams.get('page')).toBe('2');

    expect(result).toEqual({
      repos: [
        expect.objectContaining({ id: 1, rank: 3, channel: 'hot-release', platform: 'Macos' }),
        expect.objectContaining({ id: 2, rank: 4, channel: 'hot-release', platform: 'Macos' }),
      ],
      hasMore: true,
      nextPageIndex: 3,
      totalCount: 42,
    });
  });

  it('getMostPopular builds stars-desc query and omits platform qualifier for All', async () => {
    const service = new GitHubApiService('token');
    const repos = [makeRepository(10, 'owner/popular-1')];
    const makeRequestSpy = vi
      .spyOn(
        service as unknown as {
          makeRequest: (
            endpoint: string,
            options?: unknown,
            signal?: AbortSignal,
          ) => Promise<unknown>;
        },
        'makeRequest',
      )
      .mockResolvedValueOnce(makeSearchResponse(repos, 1));

    const result = await service.getMostPopular('All', 1, 20);

    const [endpoint] = makeRequestSpy.mock.calls[0] ?? [];
    const parsed = new URL(`https://api.github.com${endpoint}`);
    expect(parsed.pathname).toBe('/search/repositories');
    expect(parsed.searchParams.get('q')).toMatch(
      /^stars:>1000 archived:false created:<\d{4}-\d{2}-\d{2} pushed:>=\d{4}-\d{2}-\d{2}$/,
    );
    expect(parsed.searchParams.get('sort')).toBe('stars');
    expect(parsed.searchParams.get('order')).toBe('desc');
    expect(parsed.searchParams.get('per_page')).toBe('20');
    expect(parsed.searchParams.get('page')).toBe('1');

    expect(result).toEqual({
      repos: [
        expect.objectContaining({ id: 10, rank: 1, channel: 'most-popular', platform: 'All' }),
      ],
      hasMore: false,
      nextPageIndex: 2,
      totalCount: 1,
    });
  });

  it('searchByTopic builds topic query with platform qualifier and channel=topic', async () => {
    const service = new GitHubApiService('token');
    const repos = [makeRepository(20, 'owner/topic-1')];
    const makeRequestSpy = vi
      .spyOn(
        service as unknown as {
          makeRequest: (
            endpoint: string,
            options?: unknown,
            signal?: AbortSignal,
          ) => Promise<unknown>;
        },
        'makeRequest',
      )
      .mockResolvedValueOnce(makeSearchResponse(repos, 15));

    const result = await service.searchByTopic('rust cli', 'Linux', 3, 5);

    const [endpoint] = makeRequestSpy.mock.calls[0] ?? [];
    const parsed = new URL(`https://api.github.com${endpoint}`);
    expect(parsed.pathname).toBe('/search/repositories');
    expect(parsed.searchParams.get('q')).toBe(
      'rust cli in:name,description,topics stars:>10 archived:false linux',
    );
    expect(parsed.searchParams.get('sort')).toBe('stars');
    expect(parsed.searchParams.get('order')).toBe('desc');
    expect(parsed.searchParams.get('per_page')).toBe('5');
    expect(parsed.searchParams.get('page')).toBe('3');

    expect(result).toEqual({
      repos: [expect.objectContaining({ id: 20, rank: 11, channel: 'topic', platform: 'Linux' })],
      hasMore: false,
      nextPageIndex: 4,
      totalCount: 15,
    });
  });

  it('searchRepositories appends platform and language qualifiers, sort params, and forwards AbortSignal', async () => {
    const service = new GitHubApiService('token');
    const repos = [makeRepository(30, 'owner/search-1'), makeRepository(31, 'owner/search-2')];
    const controller = new AbortController();
    const makeRequestSpy = vi
      .spyOn(
        service as unknown as {
          makeRequest: (
            endpoint: string,
            options?: unknown,
            signal?: AbortSignal,
          ) => Promise<unknown>;
        },
        'makeRequest',
      )
      .mockResolvedValueOnce(makeSearchResponse(repos, 99));

    const result = await service.searchRepositories(
      'markdown editor',
      'Windows',
      'TypeScript',
      'MostForks',
      'Ascending',
      2,
      2,
      controller.signal,
    );

    const [endpoint, options, signal] = makeRequestSpy.mock.calls[0] ?? [];
    const parsed = new URL(`https://api.github.com${endpoint}`);
    expect(parsed.pathname).toBe('/search/repositories');
    expect(parsed.searchParams.get('q')).toBe(
      'markdown editor archived:false windows language:TypeScript',
    );
    expect(parsed.searchParams.get('sort')).toBe('forks');
    expect(parsed.searchParams.get('order')).toBe('asc');
    expect(parsed.searchParams.get('per_page')).toBe('2');
    expect(parsed.searchParams.get('page')).toBe('2');
    expect(options).toEqual({});
    expect(signal).toBe(controller.signal);

    expect(result).toEqual({
      repos: [
        expect.objectContaining({ id: 30, rank: 3, channel: 'search', platform: 'Windows' }),
        expect.objectContaining({ id: 31, rank: 4, channel: 'search', platform: 'Windows' }),
      ],
      hasMore: true,
      nextPageIndex: 3,
      totalCount: 99,
    });
  });
});

describe('GitHubApiService gist safety, status store, and AbortSignal threading', () => {
  afterEach(() => {
    githubStatusStore.resetForTest();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('invalidates cached gist file content when updated_at or raw_url changes in getAllGists', async () => {
    const existingGist: Gist = {
      id: 'gist-1',
      description: 'Cached',
      public: true,
      html_url: 'https://gist.github.com/u/gist-1',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-02T00:00:00Z',
      comments: 0,
      owner: { login: 'u', avatar_url: '' },
      files: {
        'a.ts': {
          filename: 'a.ts',
          type: 'text/plain',
          language: 'TypeScript',
          raw_url: 'https://gist.githubusercontent.com/u/gist-1/raw/rev1/a.ts',
          size: 12,
          content: 'old content',
        },
      },
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify([
              {
                id: 'gist-1',
                description: 'Updated remotely',
                public: true,
                html_url: 'https://gist.github.com/u/gist-1',
                created_at: '2026-01-01T00:00:00Z',
                updated_at: '2026-01-05T00:00:00Z',
                comments: 0,
                owner: { login: 'u', avatar_url: '' },
                files: {
                  'a.ts': {
                    filename: 'a.ts',
                    type: 'text/plain',
                    language: 'TypeScript',
                    raw_url: 'https://gist.githubusercontent.com/u/gist-1/raw/rev2/a.ts',
                    size: 20,
                  },
                },
              },
            ]),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
      ),
    );

    const service = new GitHubApiService('ghp_test');
    const gists = await service.getAllGists([existingGist]);
    expect(gists).toHaveLength(1);
    expect(gists[0].files['a.ts'].content).toBeUndefined();
  });

  it('sends diff-only PATCH payloads in updateGist without touching unmodified or locked files', async () => {
    let capturedBody: unknown = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        capturedBody = init?.body ? JSON.parse(String(init.body)) : null;
        return new Response(
          JSON.stringify({
            id: 'gist-1',
            description: 'Updated',
            public: true,
            html_url: 'https://gist.github.com/u/gist-1',
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-05T00:00:00Z',
            comments: 0,
            owner: { login: 'u', avatar_url: '' },
            files: {
              'a.ts': {
                filename: 'a.ts',
                type: 'text/plain',
                language: 'TS',
                size: 10,
                content: 'changed',
              },
              'b.ts': {
                filename: 'b.ts',
                type: 'text/plain',
                language: 'TS',
                size: 10,
                content: 'unchanged',
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );

    const service = new GitHubApiService('ghp_test');
    await service.updateGist('gist-1', {
      description: 'Updated',
      files: [
        { filename: 'a.ts', content: 'changed' },
        { filename: 'b.ts', content: 'unchanged', unchanged: true },
        { filename: 'huge.bin', content: '', locked: true },
        { filename: 'removed.ts', content: '', deleted: true },
      ],
    });

    expect(capturedBody).toEqual({
      description: 'Updated',
      files: {
        'a.ts': { content: 'changed' },
        'removed.ts': null,
      },
    });
  });

  it('reports tokenExpired to githubStatusStore on GitHub 401 but not on backend proxy UNAUTHORIZED', async () => {
    const service = new GitHubApiService('ghp_test');
    (service as unknown as { backendUrl: string | null }).backendUrl = 'http://localhost:3000/api';
    (service as unknown as { backendAuthToken: string | null }).backendAuthToken = 'secret';

    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              error: 'Unauthorized',
              code: 'UNAUTHORIZED',
            }),
            { status: 401, headers: { 'Content-Type': 'application/json' } },
          ),
      ),
    );

    await expect(service.getCurrentUser()).rejects.toThrow(BACKEND_PROXY_UNAUTHORIZED_ERROR);
    expect(githubStatusStore.getSnapshot().tokenExpired).toBe(false);

    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              message: 'Bad credentials',
            }),
            { status: 401, headers: { 'Content-Type': 'application/json' } },
          ),
      ),
    );

    await expect(service.getCurrentUser()).rejects.toThrow(GITHUB_TOKEN_INVALID_ERROR);
    expect(githubStatusStore.getSnapshot().tokenExpired).toBe(true);
  });

  it('does not report tokenExpired on HTTP 401 when setReportAuthStatus(false) is set', async () => {
    const service = new GitHubApiService('ghp_candidate');
    service.setReportAuthStatus(false);

    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              message: 'Bad credentials',
            }),
            { status: 401, headers: { 'Content-Type': 'application/json' } },
          ),
      ),
    );

    await expect(service.getCurrentUser()).rejects.toThrow(GITHUB_TOKEN_INVALID_ERROR);
    expect(githubStatusStore.getSnapshot().tokenExpired).toBe(false);
  });

  it('registers rate-limit wait in githubStatusStore and aborts cleanly when cancelled', async () => {
    const resetEpoch = Math.floor((Date.now() + 30_000) / 1000);
    const fullPage = Array.from({ length: 100 }, (_, i) => ({
      id: `gist-${i}`,
      description: `Gist ${i}`,
      public: true,
      html_url: `https://gist.github.com/u/gist-${i}`,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-02T00:00:00Z',
      comments: 0,
      owner: { login: 'u', avatar_url: '' },
      files: {},
    }));

    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify(fullPage), {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'X-RateLimit-Remaining': '2',
              'X-RateLimit-Reset': String(resetEpoch),
            },
          }),
      ),
    );

    const service = new GitHubApiService('ghp_test');
    const pending = service.getAllGists();

    await vi.waitFor(() => {
      expect(githubStatusStore.getSnapshot().rateLimitWait).not.toBeNull();
    });
    expect(githubStatusStore.getSnapshot().rateLimitWait?.source).toBe('gists');

    githubStatusStore.cancelRateLimitWait();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(githubStatusStore.getSnapshot().rateLimitWait).toBeNull();
  });

  it('aborts getAllStarredRepositories, getUserForks, and getOrganizationForks when AbortSignal is aborted', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.signal?.aborted) {
          const abortErr = new Error('Aborted');
          abortErr.name = 'AbortError';
          throw abortErr;
        }
        return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
      }),
    );

    const controller = new AbortController();
    controller.abort();

    const service = new GitHubApiService('ghp_test');
    await expect(service.getAllStarredRepositories(controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    await expect(service.getUserForks(controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    await expect(service.getOrganizationForks('my-org', controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  it('reports paginated progress via onProgress and stops when AbortSignal aborts between pages', async () => {
    const makePage = (offset: number, count: number) =>
      Array.from({ length: count }, (_, idx) => ({
        starred_at: '2026-01-01T00:00:00Z',
        repo: {
          id: offset + idx + 1,
          name: `repo-${offset + idx + 1}`,
          full_name: `owner/repo-${offset + idx + 1}`,
          description: null,
          html_url: `https://github.com/owner/repo-${offset + idx + 1}`,
          stargazers_count: 10,
          forks_count: 1,
          forks: 1,
          language: 'TypeScript',
          created_at: '2025-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
          pushed_at: '2026-01-01T00:00:00Z',
          owner: { login: 'owner', avatar_url: '' },
          topics: [],
        },
      }));

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(makePage(0, 100)), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(makePage(100, 25)), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const service = new GitHubApiService('ghp_test');
    const progressEvents: Array<{ page: number; fetchedCount: number }> = [];
    const repos = await service.getAllStarredRepositories(undefined, (progress) => {
      progressEvents.push(progress);
    });

    expect(repos).toHaveLength(125);
    expect(progressEvents).toEqual([
      { page: 1, fetchedCount: 100 },
      { page: 2, fetchedCount: 125 },
    ]);

    // Mid-pagination abort stops before fetching page 2
    const abortController = new AbortController();
    const fetchMockAbort = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify(makePage(0, 100)), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMockAbort);

    const abortedProgress: Array<{ page: number; fetchedCount: number }> = [];
    await expect(
      service.getAllStarredRepositories(abortController.signal, (progress) => {
        abortedProgress.push(progress);
        abortController.abort();
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(abortedProgress).toEqual([{ page: 1, fetchedCount: 100 }]);
    expect(fetchMockAbort).toHaveBeenCalledTimes(1);
  });
});

describe('GitHubApiService Link-header bounded concurrent pagination', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    githubStatusStore.resetForTest();
  });

  const makeStarredPayload = (ids: number[]) =>
    ids.map((id) => ({
      starred_at: '2026-01-01T00:00:00Z',
      repo: {
        id,
        name: `repo-${id}`,
        full_name: `owner/repo-${id}`,
        description: null,
        html_url: `https://github.com/owner/repo-${id}`,
        stargazers_count: id,
        forks_count: 1,
        forks: 1,
        language: 'TypeScript',
        created_at: '2025-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        pushed_at: '2026-01-01T00:00:00Z',
        owner: { login: 'owner', avatar_url: '' },
        topics: [],
        license: { spdx_id: 'MIT' },
      },
    }));

  const makeGistPayload = (ids: string[]) =>
    ids.map((id) => ({
      id,
      description: `gist-${id}`,
      public: true,
      created_at: '2025-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      html_url: `https://gist.github.com/${id}`,
      files: {
        'note.md': {
          filename: 'note.md',
          type: 'text/markdown',
          language: 'Markdown',
          raw_url: `https://gist.githubusercontent.com/raw/${id}/note.md`,
          size: 12,
        },
      },
      owner: { login: 'owner', avatar_url: '' },
    }));

  it('parseLastPageFromLinkHeader extracts rel="last" page numbers and ignores invalid inputs', () => {
    expect(
      parseLastPageFromLinkHeader(
        '<https://api.github.com/user/starred?page=2&per_page=100&sort=updated>; rel="next", <https://api.github.com/user/starred?page=30&per_page=100&sort=updated>; rel="last"',
      ),
    ).toBe(30);
    expect(
      parseLastPageFromLinkHeader('<https://api.github.com/gists?per_page=100&page=7>; rel=last'),
    ).toBe(7);
    expect(
      parseLastPageFromLinkHeader('<https://api.github.com/user/starred?page=2>; rel="next"'),
    ).toBeNull();
    expect(parseLastPageFromLinkHeader(null)).toBeNull();
    expect(
      parseLastPageFromLinkHeader('<https://api.github.com/user/starred?page=abc>; rel="last"'),
    ).toBeNull();
  });

  it('fetches pages 2..N concurrently with bounded concurrency, preserves page order, and deduplicates cross-page IDs', async () => {
    const totalPages = 6;
    let inFlight = 0;
    let peakInFlight = 0;

    // Make later pages resolve faster than earlier pages to verify index-order assembly
    const pageDelays: Record<number, number> = { 1: 0, 2: 35, 3: 25, 4: 15, 5: 5, 6: 1 };

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      const page = Number(url.searchParams.get('page') ?? '1');
      inFlight++;
      peakInFlight = Math.max(peakInFlight, inFlight);
      try {
        await new Promise((r) => setTimeout(r, pageDelays[page] ?? 0));
        // Page 1..5 have 100 items, page 6 has 10 items.
        // Inject a cross-page duplicate (id 100 repeated at start of page 2).
        const ids =
          page === 6
            ? Array.from({ length: 10 }, (_, idx) => 501 + idx)
            : page === 2
              ? [100, ...Array.from({ length: 99 }, (_, idx) => 101 + idx)]
              : Array.from({ length: 100 }, (_, idx) => (page - 1) * 100 + idx + 1);
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'X-RateLimit-Remaining': '4500',
        };
        if (page === 1) {
          headers.Link = `<https://api.github.com/user/starred?page=2&per_page=100>; rel="next", <https://api.github.com/user/starred?page=${totalPages}&per_page=100>; rel="last"`;
        }
        return new Response(JSON.stringify(makeStarredPayload(ids)), { status: 200, headers });
      } finally {
        inFlight--;
      }
    });
    vi.stubGlobal('fetch', fetchMock);

    const service = new GitHubApiService('ghp_test');
    const repos = await service.getAllStarredRepositories();

    expect(fetchMock).toHaveBeenCalledTimes(totalPages);
    expect(peakInFlight).toBeGreaterThan(1);
    expect(peakInFlight).toBeLessThanOrEqual(4);
    // 509 unique items (id 100 was duplicated on page 2 and deduplicated in order)
    expect(repos).toHaveLength(509);
    expect(repos[0].id).toBe(1);
    expect(repos[99].id).toBe(100);
    expect(repos[100].id).toBe(101);
    expect(repos[repos.length - 1].id).toBe(510);
    expect(repos[0].license).toBe('MIT');
    expect(repos[0].starred_at).toBe('2026-01-01T00:00:00Z');
  });

  it('emits monotonically non-decreasing pagination progress when pages resolve out of order', async () => {
    const totalPages = 4;
    // 后发先至：第 4 页最先返回，第 2 页最后返回，用来暴露页码回跳
    const pageDelays: Record<number, number> = { 1: 0, 2: 40, 3: 20, 4: 5 };

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      const page = Number(url.searchParams.get('page') ?? '1');
      await new Promise((r) => setTimeout(r, pageDelays[page] ?? 0));
      const ids = Array.from({ length: 100 }, (_, idx) => (page - 1) * 100 + idx + 1);
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-RateLimit-Remaining': '4500',
      };
      if (page === 1) {
        headers.Link = `<https://api.github.com/user/starred?page=${totalPages}&per_page=100>; rel="last"`;
      }
      return new Response(JSON.stringify(makeStarredPayload(ids)), { status: 200, headers });
    });
    vi.stubGlobal('fetch', fetchMock);

    const service = new GitHubApiService('ghp_test');
    const progress: Array<{ page: number; fetchedCount: number }> = [];
    const repos = await service.getAllStarredRepositories(undefined, (p) => progress.push(p));

    expect(repos).toHaveLength(400);
    expect(progress[0]).toEqual({ page: 1, fetchedCount: 100 });
    for (let i = 1; i < progress.length; i++) {
      expect(progress[i].page).toBeGreaterThanOrEqual(progress[i - 1].page);
      expect(progress[i].fetchedCount).toBeGreaterThanOrEqual(progress[i - 1].fetchedCount);
    }
    expect(progress[progress.length - 1]).toEqual({ page: totalPages, fetchedCount: 400 });
  });

  it('falls back to sequential pagination without 100ms fixed delay when Link header is absent', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      const page = Number(url.searchParams.get('page') ?? '1');
      const count = page < 4 ? 100 : 12;
      const ids = Array.from({ length: count }, (_, idx) => (page - 1) * 100 + idx + 1);
      return new Response(JSON.stringify(makeStarredPayload(ids)), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'X-RateLimit-Remaining': '4900' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    vi.useFakeTimers();
    try {
      const service = new GitHubApiService('ghp_test');
      const start = Date.now();
      // Under fake timers without advancing, completion proves zero inter-page sleep
      const repos = await service.getAllStarredRepositories();

      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(repos).toHaveLength(312);
      expect(Date.now() - start).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops concurrency to 1 when X-RateLimit-Remaining is below 200', async () => {
    let inFlight = 0;
    let peakInFlight = 0;

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      const page = Number(url.searchParams.get('page') ?? '1');
      inFlight++;
      peakInFlight = Math.max(peakInFlight, inFlight);
      try {
        await new Promise((r) => setTimeout(r, 10));
        const count = page < 4 ? 100 : 10;
        const ids = Array.from({ length: count }, (_, idx) => (page - 1) * 100 + idx + 1);
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'X-RateLimit-Remaining': '150',
        };
        if (page === 1) {
          headers.Link = `<https://api.github.com/user/starred?page=4&per_page=100>; rel="last"`;
        }
        return new Response(JSON.stringify(makeStarredPayload(ids)), { status: 200, headers });
      } finally {
        inFlight--;
      }
    });
    vi.stubGlobal('fetch', fetchMock);

    const service = new GitHubApiService('ghp_test');
    const repos = await service.getAllStarredRepositories();

    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(repos).toHaveLength(310);
    expect(peakInFlight).toBe(1);
  });

  it('aborts sibling in-flight page requests immediately on 429 or 401 and rethrows the root error', async () => {
    for (const failureMode of ['429', '401'] as const) {
      const abortedPages: number[] = [];
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const page = Number(url.searchParams.get('page') ?? '1');
        if (page === 1) {
          const ids = Array.from({ length: 100 }, (_, idx) => idx + 1);
          return new Response(JSON.stringify(makeStarredPayload(ids)), {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'X-RateLimit-Remaining': '4500',
              Link: '<https://api.github.com/user/starred?page=8&per_page=100>; rel="last"',
            },
          });
        }
        if (page === 2) {
          if (failureMode === '429') {
            return new Response(JSON.stringify({ message: 'Too Many Requests' }), {
              status: 429,
              statusText: 'Too Many Requests',
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return new Response(JSON.stringify({ message: 'Bad credentials' }), {
            status: 401,
            statusText: 'Unauthorized',
            headers: { 'Content-Type': 'application/json' },
          });
        }
        // Sibling pages hang until their child AbortSignal is aborted
        return new Promise<Response>((_resolve, reject) => {
          const onAbort = () => {
            abortedPages.push(page);
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          };
          if (init?.signal?.aborted) {
            onAbort();
          } else {
            init?.signal?.addEventListener('abort', onAbort, { once: true });
          }
        });
      });
      vi.stubGlobal('fetch', fetchMock);

      const service = new GitHubApiService('ghp_test');
      service.setReportAuthStatus(false);

      const expectedPattern =
        failureMode === '429' ? /GitHub API error: 429/ : GITHUB_TOKEN_INVALID_ERROR;
      await expect(service.getAllStarredRepositories()).rejects.toThrow(expectedPattern);
      expect(abortedPages.length).toBeGreaterThan(0);
      // Pages beyond the first wave (6, 7, 8) were never started
      expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(5);
    }
  });

  it('paginates getAllGists and getAllStarredGists concurrently with Link header, dedup, and mergeGistMetadata', async () => {
    let peakInFlight = 0;
    let inFlight = 0;

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      const page = Number(url.searchParams.get('page') ?? '1');
      inFlight++;
      peakInFlight = Math.max(peakInFlight, inFlight);
      try {
        await new Promise((r) => setTimeout(r, page === 2 ? 20 : 5));
        const ids =
          page === 1
            ? Array.from({ length: 100 }, (_, i) => `g-${i + 1}`)
            : page === 2
              ? ['g-100', ...Array.from({ length: 99 }, (_, i) => `g-${101 + i}`)]
              : ['g-200', 'g-201'];
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'X-RateLimit-Remaining': '4800',
        };
        if (page === 1) {
          headers.Link = `<https://api.github.com${url.pathname}?page=3&per_page=100>; rel="last"`;
        }
        return new Response(JSON.stringify(makeGistPayload(ids)), { status: 200, headers });
      } finally {
        inFlight--;
      }
    });
    vi.stubGlobal('fetch', fetchMock);

    const existingGist: Gist = {
      id: 'g-1',
      description: 'cached',
      public: true,
      created_at: '2025-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      html_url: 'https://gist.github.com/g-1',
      files: {
        'note.md': {
          filename: 'note.md',
          type: 'text/markdown',
          language: 'Markdown',
          raw_url: 'https://gist.githubusercontent.com/raw/g-1/note.md',
          size: 12,
          content: 'cached content',
        },
      },
      owner: { login: 'owner', avatar_url: '' },
      comments: 0,
      ai_summary: 'existing summary',
    };

    const service = new GitHubApiService('ghp_test');
    const personal = await service.getAllGists([existingGist]);
    expect(personal).toHaveLength(201);
    expect(personal[0].id).toBe('g-1');
    expect(personal[0].files['note.md'].content).toBe('cached content');
    expect(personal[0].ai_summary).toBe('existing summary');
    expect(personal[personal.length - 1].id).toBe('g-201');
    expect(peakInFlight).toBeLessThanOrEqual(3);

    const starred = await service.getAllStarredGists([existingGist]);
    expect(starred).toHaveLength(201);
    expect(starred[0].starred).toBe(true);
    expect(starred[0].files['note.md'].content).toBe('cached content');
  });

  it('getAllWatchedRepositories uses bounded parallel pagination (<=4), normalizes license & 204, deduplicates by id, and avoids fixed 100ms sleep', async () => {
    const totalPages = 10;
    let inFlight = 0;
    let peakInFlight = 0;
    const requestedPages: number[] = [];

    const makeWatchedPage = (page: number) =>
      Array.from({ length: 100 }, (_, i) => {
        // Introduce one duplicate id across page 1 -> page 2 boundary
        const id = page === 2 && i === 0 ? 100 : (page - 1) * 100 + i + 1;
        return {
          id,
          name: `watched-${id}`,
          full_name: `owner/watched-${id}`,
          description: null,
          html_url: `https://github.com/owner/watched-${id}`,
          stargazers_count: 1,
          forks_count: 0,
          language: 'TypeScript',
          topics: [],
          license: id % 2 === 0 ? { spdx_id: 'MIT', key: 'mit' } : { spdx_id: '', key: 'other' },
          owner: { login: 'owner', avatar_url: '' },
          created_at: '',
          updated_at: '',
          pushed_at: '',
        };
      });

    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = new URL(String(input));
      expect(url.pathname).toBe('/user/subscriptions');
      const page = Number(url.searchParams.get('page'));
      requestedPages.push(page);
      inFlight++;
      peakInFlight = Math.max(peakInFlight, inFlight);
      try {
        await new Promise((resolve) => setTimeout(resolve, 15));
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'X-RateLimit-Remaining': '4800',
        };
        if (page === 1) {
          headers.Link = `<https://api.github.com/user/subscriptions?page=${totalPages}&per_page=100>; rel="last"`;
        }
        return new Response(JSON.stringify(makeWatchedPage(page)), { status: 200, headers });
      } finally {
        inFlight--;
      }
    });
    vi.stubGlobal('fetch', fetchMock);

    vi.useFakeTimers();
    try {
      const service = new GitHubApiService('ghp_test');
      const startedAt = Date.now();
      const pendingRepos = service.getAllWatchedRepositories();
      // Page 1 (15ms) + 9 remaining pages at concurrency 4 = 3 waves (45ms) => 60ms total
      for (let wave = 0; wave < 4; wave++) {
        await vi.advanceTimersByTimeAsync(15);
      }
      const repos = await pendingRepos;
      const elapsedMs = Date.now() - startedAt;

      expect(requestedPages).toHaveLength(totalPages);
      expect(peakInFlight).toBeGreaterThan(1);
      expect(peakInFlight).toBeLessThanOrEqual(4);
      // Concurrent pagination completes in 4 virtual-clock waves (60ms) vs sequential 10 * 15ms (150ms)
      expect(elapsedMs).toBeLessThan(totalPages * 15);
      // 1000 items minus 1 duplicate across page boundary
      expect(repos).toHaveLength(999);
      expect(repos[0].license).toBe('other');
      expect(repos[1].license).toBe('MIT');

      // Also verify 204 empty response normalization
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
      const emptyRepos = await service.getAllWatchedRepositories();
      expect(emptyRepos).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('getAllWatchedRepositories falls back to sequential pagination when Link header is absent and aborts in-flight pages on signal', async () => {
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = new URL(String(input));
      const page = Number(url.searchParams.get('page'));
      const count = page === 1 ? 100 : 2;
      const items = Array.from({ length: count }, (_, i) => ({
        id: (page - 1) * 100 + i + 1,
        name: `w-${(page - 1) * 100 + i + 1}`,
        full_name: `owner/w-${(page - 1) * 100 + i + 1}`,
        license: { spdx_id: 'Apache-2.0' },
      }));
      return new Response(JSON.stringify(items), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'X-RateLimit-Remaining': '4800' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const service = new GitHubApiService('ghp_test');
    const repos = await service.getAllWatchedRepositories();
    expect(repos).toHaveLength(102);
    expect(repos[0].license).toBe('Apache-2.0');

    // Abort mid-flight
    const controller = new AbortController();
    const abortedSignals: boolean[] = [];
    fetchMock.mockImplementation(async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const page = Number(url.searchParams.get('page'));
      if (page === 1) {
        return new Response(
          JSON.stringify(Array.from({ length: 100 }, (_, i) => ({ id: i + 1, license: null }))),
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'X-RateLimit-Remaining': '4800',
              Link: '<https://api.github.com/user/subscriptions?page=5&per_page=100>; rel="last"',
            },
          },
        );
      }
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => {
            abortedSignals.push(true);
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          },
          { once: true },
        );
        if (page === 2) {
          setTimeout(() => controller.abort(), 5);
        }
      });
    });

    await expect(service.getAllWatchedRepositories(controller.signal)).rejects.toThrow('Aborted');
    expect(abortedSignals.length).toBeGreaterThanOrEqual(1);
  });

  it('getUserOrganizations, getUserForks, and getOrganizationForks use parallel fetchAllPages with <=4 concurrency and id deduplication', async () => {
    let inFlight = 0;
    let peakInFlight = 0;

    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = new URL(String(input));
      const page = Number(url.searchParams.get('page'));
      inFlight++;
      peakInFlight = Math.max(peakInFlight, inFlight);
      try {
        await new Promise((resolve) => setTimeout(resolve, 15));
        const items =
          page < 6
            ? Array.from({ length: 100 }, (_, i) => ({
                id: page === 2 && i === 0 ? 100 : (page - 1) * 100 + i + 1,
                login: `item-${(page - 1) * 100 + i + 1}`,
                name: `fork-${(page - 1) * 100 + i + 1}`,
                full_name: `owner/fork-${(page - 1) * 100 + i + 1}`,
              }))
            : [{ id: 501, login: 'item-501', name: 'fork-501', full_name: 'owner/fork-501' }];
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'X-RateLimit-Remaining': '4800',
        };
        if (page === 1) {
          headers.Link = `<https://api.github.com${url.pathname}?per_page=100&page=6>; rel="last"`;
        }
        return new Response(JSON.stringify(items), { status: 200, headers });
      } finally {
        inFlight--;
      }
    });
    vi.stubGlobal('fetch', fetchMock);

    const service = new GitHubApiService('ghp_test');
    const orgs = await service.getUserOrganizations();
    expect(orgs).toHaveLength(500);
    expect(peakInFlight).toBeGreaterThan(1);
    expect(peakInFlight).toBeLessThanOrEqual(4);

    peakInFlight = 0;
    const userForks = await service.getUserForks();
    expect(userForks).toHaveLength(500);
    expect(peakInFlight).toBeGreaterThan(1);
    expect(peakInFlight).toBeLessThanOrEqual(4);

    peakInFlight = 0;
    const orgForks = await service.getOrganizationForks('acme');
    expect(orgForks).toHaveLength(500);
    expect(peakInFlight).toBeGreaterThan(1);
    expect(peakInFlight).toBeLessThanOrEqual(4);
  });

  it('graphqlFetchRepositories conditionally requests and maps viewerHasStarred only when includeViewerHasStarred is true', async () => {
    const queries: string[] = [];
    const fetchMock = vi.fn(async (_input: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { query: string };
      queries.push(body.query);
      const includeStarred = body.query.includes('viewerHasStarred');
      return new Response(
        JSON.stringify({
          data: {
            a0: {
              databaseId: 42,
              name: 'repo',
              nameWithOwner: 'owner/repo',
              description: 'desc',
              url: 'https://github.com/owner/repo',
              stargazerCount: 10,
              forkCount: 2,
              primaryLanguage: { name: 'TypeScript' },
              createdAt: '2025-01-01T00:00:00Z',
              updatedAt: '2025-01-02T00:00:00Z',
              pushedAt: '2025-01-03T00:00:00Z',
              repositoryTopics: { nodes: [] },
              owner: { login: 'owner', avatarUrl: '' },
              licenseInfo: { spdxId: 'MIT' },
              isArchived: false,
              isDisabled: false,
              isFork: false,
              isTemplate: false,
              issues: { totalCount: 1 },
              defaultBranchRef: { name: 'main' },
              ...(includeStarred ? { viewerHasStarred: true } : {}),
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const service = new GitHubApiService('ghp_test');

    const defaultMap = await service.graphqlFetchRepositories(['owner/repo']);
    expect(queries[0]).not.toContain('viewerHasStarred');
    expect('viewer_has_starred' in (defaultMap.get('owner/repo') ?? {})).toBe(false);

    const withStarredMap = await service.graphqlFetchRepositories(['owner/repo'], {
      includeViewerHasStarred: true,
    });
    expect(queries[1]).toContain('viewerHasStarred');
    expect(withStarredMap.get('owner/repo')?.viewer_has_starred).toBe(true);
  });

  it('fetchAllPages stops sequential fallback when a full page without Link header returns only duplicates', async () => {
    const duplicatePage = Array.from({ length: 100 }, (_, i) => ({
      id: i + 1,
      name: `w-${i + 1}`,
      full_name: `owner/w-${i + 1}`,
      license: null,
    }));
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify(duplicatePage), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'X-RateLimit-Remaining': '4800' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const service = new GitHubApiService('ghp_test');
    const repos = await service.getAllWatchedRepositories();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(repos).toHaveLength(100);
  });
});

describe('GitHubApiService.getRepositoryReadmeByPath', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('forwards the blob ref as the contents API ref query parameter', async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({ encoding: 'base64', content: btoa('# Hi'), path: 'docs/a.md' }),
          { status: 200 },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const service = new GitHubApiService('ghp_test');

    await expect(
      service.getRepositoryReadmeByPath('owner', 'repo', 'docs/a.md', undefined, 'feature branch'),
    ).resolves.toBe('# Hi');
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://api.github.com/repos/owner/repo/contents/docs/a.md?ref=feature%20branch',
    );
  });

  it('omits the ref query parameter when no ref is provided', async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({ encoding: 'base64', content: btoa('# Hi'), path: 'docs/a.md' }),
          { status: 200 },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const service = new GitHubApiService('ghp_test');

    await expect(service.getRepositoryReadmeByPath('owner', 'repo', 'docs/a.md')).resolves.toBe(
      '# Hi',
    );
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://api.github.com/repos/owner/repo/contents/docs/a.md',
    );
  });

  it('returns empty string on 404 even when throwOnError is true', async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const service = new GitHubApiService('ghp_test');

    await expect(
      service.getRepositoryReadmeByPath('owner', 'repo', 'docs/missing.md', undefined, 'main', {
        throwOnError: true,
      }),
    ).resolves.toBe('');
  });

  it('rethrows 401, 403 rate limit, 403 forbidden, and 429 errors when throwOnError is true', async () => {
    const createService = () => {
      const service = new GitHubApiService('ghp_test');
      service.setReportAuthStatus(false);
      return service;
    };

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(
        async () => new Response(JSON.stringify({ message: 'Bad credentials' }), { status: 401 }),
      ),
    );
    await expect(
      createService().getRepositoryReadmeByPath('owner', 'repo', 'docs/a.md', undefined, 'main', {
        throwOnError: true,
      }),
    ).rejects.toThrow(/GitHub token expired or invalid/i);

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(
        async () =>
          new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
            status: 403,
            headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1900000000' },
          }),
      ),
    );
    await expect(
      createService().getRepositoryReadmeByPath('owner', 'repo', 'docs/a.md', undefined, 'main', {
        throwOnError: true,
      }),
    ).rejects.toThrow(/rate limit/i);

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(
        async () => new Response(JSON.stringify({ message: 'Forbidden' }), { status: 403 }),
      ),
    );
    await expect(
      createService().getRepositoryReadmeByPath('owner', 'repo', 'docs/a.md', undefined, 'main', {
        throwOnError: true,
      }),
    ).rejects.toMatchObject({ status: 403 });

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(
        async () => new Response(JSON.stringify({ message: 'Too Many Requests' }), { status: 429 }),
      ),
    );
    await expect(
      createService().getRepositoryReadmeByPath('owner', 'repo', 'docs/a.md', undefined, 'main', {
        throwOnError: true,
      }),
    ).rejects.toMatchObject({ status: 429 });
  });

  it('rethrows abort error immediately when signal is aborted', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    const service = new GitHubApiService('ghp_test');
    const controller = new AbortController();
    controller.abort();

    await expect(
      service.getRepositoryReadmeByPath('owner', 'repo', 'docs/a.md', controller.signal, 'main', {
        throwOnError: true,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

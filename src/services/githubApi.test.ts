import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repository, Release } from '../types';
import { logger } from './logger';
import {
  __reset403WarnStateForTest,
  __setGithubSearchPacingForTest,
  BACKEND_PROXY_UNAUTHORIZED_ERROR,
  GITHUB_TOKEN_INVALID_ERROR,
  GitHubApiService,
} from './githubApi';

beforeEach(() => {
  __setGithubSearchPacingForTest(0);
});

const makeRepository = (id: number, fullName: string, overrides: Partial<Repository> = {}): Repository => {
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

const makeRelease = (id: number, publishedAt: string, overrides: Partial<Release> = {}): Release => ({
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
      releasePage([latest, older]) as never
    );
    vi.spyOn(service, 'fetchAllReleasesForRepo').mockResolvedValueOnce([] as never);

    const repo = makeRepository(10, 'owner/repo', { has_fetched_releases: true, last_release_fetch_time: '2026-01-02T00:00:00.000Z' });

    const result = await service.getMultipleRepositoryReleases(
      [repo],
      { includePreRelease: true, refreshExistingAssets: true }
    );

    // 新列表包含水印后的最新 Release
    expect(result.releases.map(r => r.id)).toEqual([1]);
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
      releasePage([latest, older]) as never
    );

    const repo = makeRepository(10, 'owner/repo', { has_fetched_releases: true, last_release_fetch_time: '2026-01-02T00:00:00.000Z' });

    const result = await service.getMultipleRepositoryReleases(
      [repo],
      { includePreRelease: true, refreshExistingAssets: true }
    );

    expect(result.releases).toHaveLength(0);
    expect(result.latestReleases).toHaveLength(1);
    expect(result.latestReleases![0].id).toBe(1);
    expect(result.latestReleases![0].repository.id).toBe(10);
  });

  it('does not populate latestReleases when refreshExistingAssets is disabled', async () => {
    const service = new GitHubApiService('token');
    const latest = makeRelease(1, '2026-01-03T00:00:00.000Z');

    vi.spyOn(service, 'getRepositoryReleasesPage').mockResolvedValueOnce(releasePage([latest]) as never);

    const repo = makeRepository(10, 'owner/repo', { has_fetched_releases: true, last_release_fetch_time: '2026-01-02T00:00:00.000Z' });

    const result = await service.getMultipleRepositoryReleases(
      [repo],
      { includePreRelease: true, refreshExistingAssets: false }
    );

    expect(result.latestReleases).toBeUndefined();
  });

  it('skips a prerelease latest when includePreRelease is false and collects the newest stable release instead', async () => {
    const service = new GitHubApiService('token');
    const prerelease = makeRelease(1, '2026-01-05T00:00:00.000Z', { prerelease: true });
    const stable = makeRelease(2, '2026-01-04T00:00:00.000Z');

    // 第一页第一条是新发布（预发布），其下才是最新的正式发行
    vi.spyOn(service, 'getRepositoryReleasesPage').mockResolvedValueOnce(
      releasePage([prerelease, stable]) as never
    );

    const repo = makeRepository(10, 'owner/repo', { has_fetched_releases: true, last_release_fetch_time: '2026-01-02T00:00:00.000Z' });

    const result = await service.getMultipleRepositoryReleases(
      [repo],
      { includePreRelease: false, refreshExistingAssets: true }
    );

    // 最新 Release 应跳过预发布，收集到第一个正式发行
    expect(result.latestReleases).toHaveLength(1);
    expect(result.latestReleases![0].id).toBe(2);
    expect(result.latestReleases![0].repository.id).toBe(10);
  });

  it('continues past page one of only prereleases to collect the newest stable release', async () => {
    const service = new GitHubApiService('token');
    // 第一页 10 条全是预发布（且都在水印之后），第二页才出现正式版
    const page1 = Array.from({ length: 10 }, (_, i) =>
      makeRelease(100 + i, `2026-01-${String(20 - i).padStart(2, '0')}T00:00:00.000Z`, { prerelease: true })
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

    const result = await service.getMultipleRepositoryReleases(
      [repo],
      { includePreRelease: false, refreshExistingAssets: true }
    );

    expect(result.latestReleases).toHaveLength(1);
    expect(result.latestReleases![0].id).toBe(50);
    expect(result.latestReleases![0].repository.id).toBe(10);
    // 正式版在水印之后，应进入新列表；预发布被 includePreRelease=false 过滤
    expect(result.releases.map(r => r.id)).toEqual([50]);
  });
});

describe('GitHubApiService.getWatchedRepositories', () => {
  it('returns [] when GitHub responds 204 and makeRequest normalizes the body to null', async () => {
    const service = new GitHubApiService('token');
    // 复现 issue #285：GitHub 对 watched repos 返回 204 空响应体，makeRequest 归一化为 null
    vi.spyOn(service as unknown as { makeRequest: () => Promise<unknown> }, 'makeRequest').mockResolvedValueOnce(null as never);

    const repos = await service.getWatchedRepositories();

    expect(repos).toEqual([]);
  });

  it('normalizes raw license objects into SPDX ids', async () => {
    const service = new GitHubApiService('token');
    const repo = makeRepository(10, 'owner/repo', {
      license: { key: 'mit', name: 'MIT License', spdx_id: 'MIT', url: 'https://api.github.com/licenses/mit', node_id: 'x' } as never,
    });
    vi.spyOn(service as unknown as { makeRequest: () => Promise<unknown> }, 'makeRequest').mockResolvedValueOnce([repo] as never);

    const [result] = await service.getWatchedRepositories();

    expect(result.license).toBe('MIT');
  });

  it('paginates /user/subscriptions only and stops on a partial page', async () => {
    const service = new GitHubApiService('token');
    const makeRequestSpy = vi.spyOn(service as unknown as { makeRequest: () => Promise<unknown> }, 'makeRequest')
      .mockResolvedValueOnce(Array.from({ length: 100 }, (_, i) => makeRepository(i + 1, `owner/repo-${i + 1}`)) as never)
      .mockResolvedValueOnce([makeRepository(999, 'owner/last')] as never);

    const repos = await service.getAllWatchedRepositories();

    expect(repos).toHaveLength(101);
    // 固定分页行为与端点序列：只走 /user/subscriptions
    // （旧的 /users/{login}/subscriptions 并行合并已整体移除，由编译器兜底）
    expect(makeRequestSpy.mock.calls.map((call: unknown[]) => (call[0] as string).split('?')[0])).toEqual([
      '/user/subscriptions',
      '/user/subscriptions',
    ]);
  });
});


describe('GitHubApiService.getRepositoryReleases draft filtering', () => {
  it('excludes draft releases with null publication times from direct GitHub results', async () => {
    const service = new GitHubApiService('token');
    const draft = { ...makeRelease(1, '2026-01-03T00:00:00.000Z'), draft: true, published_at: null };
    const published = makeRelease(2, '2026-01-02T00:00:00.000Z');
    vi.spyOn(service as unknown as { makeRequest: () => Promise<unknown> }, 'makeRequest')
      .mockResolvedValueOnce([draft, published] as never);

    const releases = await service.getRepositoryReleases('owner', 'repo');

    expect(releases).toEqual([expect.objectContaining({ id: published.id, published_at: published.published_at })]);
  });
});


describe('GitHubApiService.searchRepositoryIssues', () => {
  it('strips embedded qualifiers, boolean operators, and prefixed tokens from untrusted keywords', async () => {
    const service = new GitHubApiService('token');
    const makeRequestSpy = vi.spyOn(service as unknown as { makeRequest: () => Promise<unknown> }, 'makeRequest')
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
    const query = decodeURIComponent(endpoint.slice('/search/issues?q='.length).split('&')[0] ?? '');
    expect(query.split(/\s+/)).toEqual(['repo:owner/repo', 'is:issue', 'crash', 'audio', 'crackle']);
  });

  it('does not call the search endpoint when no plain-text keywords survive sanitization', async () => {
    const service = new GitHubApiService('token');
    const makeRequestSpy = vi.spyOn(service as unknown as { makeRequest: () => Promise<unknown> }, 'makeRequest');

    await expect(service.searchRepositoryIssues('owner', 'repo', [
      'repo:other/repo',
      'OR AND NOT',
      '-is:pr',
      '(repo:github/docs)',
    ])).resolves.toEqual([]);

    // 裸 repo+is:issue 查询会命中仓库内任意 Issue：无纯文本关键词时不得发起请求。
    expect(makeRequestSpy).not.toHaveBeenCalled();
  });

  it('normalizes search hits into bounded issue reads', async () => {
    const service = new GitHubApiService('token');
    vi.spyOn(service as unknown as { makeRequest: () => Promise<unknown> }, 'makeRequest')
      .mockResolvedValueOnce({
        total_count: 1,
        items: [{
          number: 42,
          title: 'App crashes on start',
          state: 'closed',
          html_url: 'https://github.com/owner/repo/issues/42',
          body: 'Crash body',
          comments: 2,
          updated_at: '2026-06-01T00:00:00.000Z',
          labels: [{ name: 'bug' }, { name: 'crash' }],
        }],
      } as never);

    await expect(service.searchRepositoryIssues('owner', 'repo', ['crash'])).resolves.toEqual([{
      number: 42,
      title: 'App crashes on start',
      state: 'closed',
      html_url: 'https://github.com/owner/repo/issues/42',
      body: 'Crash body',
      comments: 2,
      updated_at: '2026-06-01T00:00:00.000Z',
      labels: ['bug', 'crash'],
    }]);
  });
});

describe('GitHubApiService repository chat read APIs', () => {
  it('resolves default branch, immutable head SHA, and a recursive tree through tagged read requests', async () => {
    const service = new GitHubApiService('token');
    const makeRequestSpy = vi.spyOn(service as unknown as { makeRequest: () => Promise<unknown> }, 'makeRequest')
      .mockResolvedValueOnce({ default_branch: 'main' } as never)
      .mockResolvedValueOnce({ sha: 'abcdef1234567890' } as never)
      .mockResolvedValueOnce({ sha: 'tree-sha', truncated: false, tree: [{ path: 'src/App.tsx', type: 'blob', sha: 'file-sha' }] } as never);

    await expect(service.getRepositoryMeta('owner', 'repo')).resolves.toEqual({ defaultBranch: 'main' });
    await expect(service.getRepositoryHeadSha('owner', 'repo', 'main')).resolves.toBe('abcdef1234567890');
    await expect(service.getRepositoryTree('owner', 'repo', 'abcdef1234567890')).resolves.toMatchObject({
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
    const makeRequestSpy = vi.spyOn(service as unknown as { makeRequest: () => Promise<unknown> }, 'makeRequest')
      .mockResolvedValueOnce({
        type: 'file',
        path: 'src/App.tsx',
        sha: 'file-sha',
        size: 20,
        encoding: 'base64',
        content: btoa('export const App = () => null;'),
      } as never);

    await expect(service.getRepositoryFile('owner', 'repo', 'src/App.tsx', 'abcdef1234567890')).resolves.toMatchObject({
      path: 'src/App.tsx',
      ref: 'abcdef1234567890',
      sha: 'file-sha',
      content: 'export const App = () => null;',
    });
    const requestCalls = makeRequestSpy.mock.calls as unknown as Array<[string]>;
    expect(requestCalls[0]?.[0]).toContain('?ref=abcdef1234567890');

    await expect(service.getRepositoryFile('owner', 'repo', '.env.production', 'abcdef1234567890')).rejects.toThrow(/excluded/i);
    await expect(service.getRepositoryFile('owner', 'repo', 'package-lock.json', 'abcdef1234567890')).rejects.toThrow(/excluded/i);
    await expect(service.getRepositoryFile('owner', 'repo', 'config/secrets.json', 'abcdef1234567890')).rejects.toThrow(/excluded/i);
    await expect(service.getRepositoryFile('owner', 'repo', 'config/credentials.json', 'abcdef1234567890')).rejects.toThrow(/excluded/i);
    await expect(service.getRepositoryFile('owner', 'repo', 'keys/private_key.txt', 'abcdef1234567890')).rejects.toThrow(/excluded/i);
    await expect(service.getRepositoryFile('owner', 'repo', 'keys/id_rsa.pub', 'abcdef1234567890')).rejects.toThrow(/excluded/i);
    expect(makeRequestSpy).toHaveBeenCalledTimes(1);
  });

  it('allows a bounded Markdown evidence file at the pinned SHA without weakening the normal file limit or sensitive-path guard', async () => {
    const service = new GitHubApiService('token');
    const largeMarkdown = `# Deployment\n\n${'documented content\n'.repeat(8_000)}`;
    expect(new TextEncoder().encode(largeMarkdown).byteLength).toBeGreaterThan(96 * 1024);
    expect(new TextEncoder().encode(largeMarkdown).byteLength).toBeLessThan(512 * 1024);
    const makeRequestSpy = vi.spyOn(service as unknown as { makeRequest: () => Promise<unknown> }, 'makeRequest')
      .mockResolvedValue({
        type: 'file',
        path: 'docs/deployment.markdown',
        sha: 'markdown-sha',
        size: new TextEncoder().encode(largeMarkdown).byteLength,
        encoding: 'base64',
        content: btoa(largeMarkdown),
      } as never);

    await expect(service.getRepositoryFile('owner', 'repo', 'docs/deployment.markdown', 'abcdef1234567890')).rejects.toThrow(/96 KB/i);
    await expect(service.getRepositoryMarkdownEvidenceFile('owner', 'repo', 'docs/deployment.markdown', 'abcdef1234567890')).resolves.toMatchObject({
      path: 'docs/deployment.markdown',
      ref: 'abcdef1234567890',
      sha: 'markdown-sha',
      content: largeMarkdown,
    });
    await expect(service.getRepositoryMarkdownEvidenceFile('owner', 'repo', 'docs/credentials.md', 'abcdef1234567890')).rejects.toThrow(/excluded/i);
    await expect(service.getRepositoryMarkdownEvidenceFile('owner', 'repo', 'src/main.ts', 'abcdef1234567890')).rejects.toThrow(/not Markdown/i);

    const requestCalls = makeRequestSpy.mock.calls as unknown as Array<[string, { operationTag?: string } | undefined]>;
    expect(requestCalls).toHaveLength(2);
    expect(requestCalls[1]?.[0]).toContain('?ref=abcdef1234567890');
    expect(requestCalls[1]?.[1]).toEqual({ operationTag: 'repository-chat:markdown-evidence' });
  });
});

describe('GitHubApiService 401 来源区分', () => {
  const makeJsonResponse = (status: number, body: unknown): Response => ({
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 401 ? 'Unauthorized' : '',
    headers: { get: () => null },
    json: async () => body,
  } as unknown as Response);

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
    vi.mocked(window.fetch).mockResolvedValue(makeJsonResponse(401, { error: 'Unauthorized', code: 'UNAUTHORIZED' }));

    await expect(service.getCurrentUser()).rejects.toThrow(BACKEND_PROXY_UNAUTHORIZED_ERROR);
    expect(window.fetch).toHaveBeenCalledWith('http://localhost:3000/api/proxy/github/user', expect.anything());
  });

  it('代理 401（code=AUTH_NOT_CONFIGURED）映射为指向 API Secret 的双语文案，而不是 GitHub token 无效', async () => {
    const service = new GitHubApiService('token');
    setBackendProxy(service);
    vi.mocked(window.fetch).mockResolvedValue(makeJsonResponse(401, { error: 'The server generated its own API secret (security hardening).', code: 'AUTH_NOT_CONFIGURED' }));

    const error: unknown = await service.getCurrentUser().catch((e: unknown) => e);
    // 关键断言：不得落入 GITHUB_TOKEN_INVALID_ERROR（否则会误导用户去重置 GitHub Token）
    expect((error as Error).message).not.toBe(GITHUB_TOKEN_INVALID_ERROR);
    // 双语注册表文案（zh/en）均包含 "API Secret" 指引
    expect((error as Error).message).toContain('API Secret');
  });

  it('代理转发的 GitHub 401（无 code 标记）仍映射为 GITHUB_TOKEN_INVALID_ERROR', async () => {
    const service = new GitHubApiService('token');
    setBackendProxy(service);
    vi.mocked(window.fetch).mockResolvedValue(makeJsonResponse(401, { message: 'Bad credentials', documentation_url: 'https://docs.github.com' }));

    await expect(service.getCurrentUser()).rejects.toThrow(GITHUB_TOKEN_INVALID_ERROR);
  });

  it('直连 GitHub 401 映射为 GITHUB_TOKEN_INVALID_ERROR', async () => {
    const service = new GitHubApiService('token');
    vi.mocked(window.fetch).mockResolvedValue(makeJsonResponse(401, { message: 'Bad credentials' }));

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
    const hangFetch = vi.fn((_url: unknown, init?: RequestInit): Promise<Response> =>
      new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('The operation was aborted.', 'AbortError'))
        );
      })
    );
    vi.stubGlobal('fetch', hangFetch);
    const service = new GitHubApiService('token');

    const assertion = expect(service.getCurrentUser()).rejects.toThrow(
      'GitHub API request timed out after 30000ms'
    );
    // 4 次尝试（每次 30s 超时）+ 3 次退避（1s/2s/4s）
    await vi.advanceTimersByTimeAsync(30_000 + 1_000 + 30_000 + 2_000 + 30_000 + 4_000 + 30_000);
    await assertion;
    expect(hangFetch).toHaveBeenCalledTimes(4);
  });

  it('非幂等请求（POST）超时后不重试，直接抛出超时错误', async () => {
    vi.useFakeTimers();
    const hangFetch = vi.fn((_url: unknown, init?: RequestInit): Promise<Response> =>
      new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('The operation was aborted.', 'AbortError'))
        );
      })
    );
    vi.stubGlobal('fetch', hangFetch);
    const service = new GitHubApiService('token');
    const makeRequest = (service as unknown as {
      makeRequest: (endpoint: string, options: RequestInit) => Promise<unknown>;
    }).makeRequest.bind(service);

    const assertion = expect(makeRequest('/gists', { method: 'POST', body: '{}' })).rejects.toThrow(
      'GitHub API request timed out after 30000ms'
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
        json: () => attempt === 1
          ? new Promise((_, reject) => {
              init?.signal?.addEventListener('abort', () =>
                reject(new DOMException('The operation was aborted.', 'AbortError'))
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
        json: () => new Promise((_, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('The operation was aborted.', 'AbortError'))
          );
        }),
      } as unknown as Response)
    );
    vi.stubGlobal('fetch', fetchMock);

    const assertion = expect(service.getCurrentUser()).rejects.toThrow(
      'GitHub API request timed out after 30000ms'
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
    (service as unknown as { getRepositoryReleasesPage: typeof pageStub })
      .getRepositoryReleasesPage = pageStub;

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
  const make403Response = (headers: Record<string, string>, body: unknown): Response => ({
    ok: false,
    status: 403,
    statusText: 'Forbidden',
    headers: { get: (name: string) => headers[name] ?? null },
    json: async () => body,
    clone() {
      return this as unknown as Response;
    },
  } as unknown as Response);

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
    vi.stubGlobal('fetch', vi.fn(async () => make403Response({}, { message: 'forbidden' })));
    const service = new GitHubApiService('token');

    await expect(service.getCurrentUser()).rejects.toThrow('GitHub API error: 403 Forbidden');
    await expect(service.getCurrentUser()).rejects.toThrow('GitHub API error: 403 Forbidden');

    const failedWarns = warnSpy.mock.calls.filter(([, message]) => message === 'forbidden');
    const failedDebugs = debugSpy.mock.calls.filter(([, message]) => message === 'forbidden (deduplicated)');
    expect(failedWarns).toHaveLength(1);
    expect(failedDebugs).toHaveLength(1);
  });

  it('rate-limit 403 与 token-permission 403 同样按端点去重', async () => {
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => {});
    const service = new GitHubApiService('token');

    vi.stubGlobal('fetch', vi.fn(async () => make403Response({ 'X-RateLimit-Remaining': '0' }, { message: 'rate limit' })));
    await expect(service.getCurrentUser()).rejects.toThrow(/rate limit exceeded/);
    await expect(service.getCurrentUser()).rejects.toThrow(/rate limit exceeded/);

    vi.stubGlobal('fetch', vi.fn(async () => make403Response({}, { message: 'Resource not accessible by personal access token' })));
    await expect(service.getCurrentUser()).rejects.toThrow(/not accessible/);
    await expect(service.getCurrentUser()).rejects.toThrow(/not accessible/);

    const rateLimitWarns = warnSpy.mock.calls.filter(([, message]) => message === 'API request failed: rate limit exceeded');
    const rateLimitDebugs = debugSpy.mock.calls.filter(([, message]) => message === 'API request failed: rate limit exceeded (deduplicated)');
    const permissionWarns = warnSpy.mock.calls.filter(([, message]) => message === 'API request failed: token permission');
    const permissionDebugs = debugSpy.mock.calls.filter(([, message]) => message === 'API request failed: token permission (deduplicated)');
    expect(rateLimitWarns).toHaveLength(1);
    expect(rateLimitDebugs).toHaveLength(1);
    expect(permissionWarns).toHaveLength(1);
    expect(permissionDebugs).toHaveLength(1);
  });

  it('去重键包含后端路由：直连与代理的同端点 403 各自 warn 一次', async () => {
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async () => make403Response({}, { message: 'forbidden' })));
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
    vi.stubGlobal('fetch', vi.fn(async () => make403Response({}, { message: 'forbidden' })));

    await expect(new GitHubApiService('session-token').getCurrentUser()).rejects.toThrow('GitHub API error: 403 Forbidden');
    await expect(new GitHubApiService('session-token').getCurrentUser()).rejects.toThrow('GitHub API error: 403 Forbidden');

    expect(warnSpy.mock.calls.filter(([, message]) => message === 'forbidden')).toHaveLength(1);
    expect(debugSpy.mock.calls.filter(([, message]) => message === 'forbidden (deduplicated)')).toHaveLength(1);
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
    const jsonResponse = (body: unknown) => new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'X-RateLimit-Remaining': '1', 'X-RateLimit-Reset': String(reset) },
    });
    const fetchMock = vi.fn()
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
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ message: 'rate limit' }), {
      status: 403,
      headers: { 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': String(searchReset) },
    }));
    vi.stubGlobal('fetch', fetchMock);
    const service = new GitHubApiService('token');

    const expected = new Date(searchReset * 1000).toLocaleString();
    await expect(service.searchRepositoriesRaw('q', 25)).rejects.toThrow(expected);
  });

  it('search 403 缺少 X-RateLimit-Reset 时显示 unknown，不复用核心桶重置时间', async () => {
    const coreReset = Math.floor(Date.now() / 1000) + 3600;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ login: 'me' }), {
        status: 200,
        headers: { 'X-RateLimit-Remaining': '4999', 'X-RateLimit-Reset': String(coreReset) },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'rate limit' }), {
        status: 403,
        headers: { 'X-RateLimit-Remaining': '0' },
      }));
    vi.stubGlobal('fetch', fetchMock);
    const service = new GitHubApiService('token');

    await service.getCurrentUser();
    await expect(service.searchRepositoriesRaw('q', 25)).rejects.toThrow('Resets at unknown');
  });

  it('search 响应低剩余量/未来重置不污染核心桶：后续核心请求立即发出', async () => {
    vi.useFakeTimers();
    const futureReset = Math.floor(Date.now() / 1000) + 3600;
    const coreOk = () => new Response(JSON.stringify({ login: 'me' }), {
      status: 200,
      headers: { 'X-RateLimit-Remaining': '4999', 'X-RateLimit-Reset': String(Math.floor(Date.now() / 1000) + 60) },
    });
    const searchLow = () => new Response(JSON.stringify({ total_count: 0, items: [] }), {
      status: 200,
      headers: { 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': String(futureReset) },
    });
    const fetchMock = vi.fn()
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
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ total_count: 0, items: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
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
        const aliases = [...parsed.query.matchAll(/\ba(\d+): repository\(owner: "([^"]+)", name: "([^"]+)"\)/g)];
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
            readmeMd: null, readmeLowerMd: null, readmeUpperMd: null, readmeRst: null, readmePlain: null,
            rootTree: { entries: [{ name: 'src', type: 'tree' }, { name: 'package.json', type: 'blob' }] },
          },
          a1: {
            readmeMd: null, readmeLowerMd: null, readmeUpperMd: null, readmeRst: null, readmePlain: null,
            rootTree: null,
          },
          a2: {
            readmeMd: null, readmeLowerMd: null, readmeUpperMd: null, readmeRst: null, readmePlain: null,
            rootTree: { entries: [{ name: 'README', type: 'tree' }] },
          },
        };
        for (let i = 0; i < 7; i++) {
          data[`a${i + 3}`] = {
            readmeMd: null, readmeLowerMd: null, readmeUpperMd: null, readmeRst: null, readmePlain: null,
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
      return new Response(JSON.stringify({
        content: encodeBase64(`REST fallback for ${pathname}`),
        encoding: 'base64',
      }), { status: 200 });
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
        return new Response(JSON.stringify({ errors: [{ message: 'GraphQL down' }] }), { status: 200 });
      }
      restCalls.push(pathname);
      return new Response(JSON.stringify({
        content: encodeBase64(`REST ${pathname}`),
        encoding: 'base64',
      }), { status: 200 });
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
            readmeLowerMd: null, readmeUpperMd: null, readmeRst: null, readmePlain: null,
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
                readmeMd: null, readmeLowerMd: null, readmeUpperMd: null, readmeRst: null, readmePlain: null,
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

    expect(restPaths).toEqual([
      '/repos/org/rate-limited/readme',
      '/repos/org/tree-timeout/readme',
    ]);
    expect(result.get('org/rate-limited')).toBe('REST fallback for /repos/org/rate-limited/readme');
    expect(result.get('org/tree-timeout')).toBe('REST fallback for /repos/org/tree-timeout/readme');
    expect(result.get('org/missing-repo')).toBe('');
  });
});

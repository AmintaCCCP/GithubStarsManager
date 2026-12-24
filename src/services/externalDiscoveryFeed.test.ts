import { afterEach, describe, expect, it, vi } from 'vitest';
import { GitHubApiService } from './githubApi';
import {
  loadExternalDiscoveryFeed,
  readExternalDiscoveryFeed,
  readExternalDiscoveryRssFeed,
} from './externalDiscoveryFeed';

afterEach(() => vi.unstubAllGlobals());

describe('external discovery feed', () => {
  it('checks format before saving and fetches without credentials', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ repositories: ['owner/repo'] }), { status: 200 }),
      );
    vi.stubGlobal('fetch', fetchMock);
    expect(await readExternalDiscoveryFeed('https://example.com/feed.json')).toEqual([
      'owner/repo',
    ]);
    expect(fetchMock).toHaveBeenCalledWith('https://example.com/feed.json', {
      headers: { Accept: 'application/json, application/rss+xml, application/xml, text/xml' },
      credentials: 'omit',
      signal: expect.any(AbortSignal),
    });
  });

  it('resolves feed entries to GitHub repository cards', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            repositories: ['https://github.com/owner/repo', 'owner/missing'],
          }),
          { status: 200 },
        ),
      ),
    );
    const api = {
      getRepositoryDetails: vi
        .fn()
        .mockResolvedValueOnce({ id: 1, name: 'repo', full_name: 'owner/repo' })
        .mockRejectedValueOnce(new Error('Not Found')),
    } as unknown as GitHubApiService;
    const result = await loadExternalDiscoveryFeed(
      'https://example.com/feed.json',
      'external:one',
      api,
    );
    expect(result.repos).toMatchObject([
      { id: 1, channel: 'external:one', platform: 'All', rank: 1 },
    ]);
    expect(result.hasMore).toBe(false);
    expect(result.totalCount).toBe(1);
  });

  it('reports malformed feeds instead of creating an empty channel', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 200 })));
    await expect(readExternalDiscoveryFeed('https://example.com/feed.json')).rejects.toThrow(
      'Invalid feed format',
    );
  });

  it('reports an unreadable browser feed without contacting GitHub', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(readExternalDiscoveryFeed('https://example.com/feed.json')).rejects.toThrow(
      'CORS',
    );
  });

  it('stops reading a feed once its streamed body exceeds the size limit', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(128_001));
      },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(stream, { status: 200 })));
    await expect(readExternalDiscoveryFeed('https://example.com/feed.json')).rejects.toThrow(
      'too large',
    );
  });

  it('times out while reading a stalled feed body', async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi.fn().mockImplementation((_url: string, options: RequestInit) => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            options.signal?.addEventListener('abort', () =>
              controller.error(new DOMException('Aborted', 'AbortError')),
            );
          },
        });
        return Promise.resolve(new Response(stream, { status: 200 }));
      });
      vi.stubGlobal('fetch', fetchMock);
      const result = readExternalDiscoveryFeed('https://example.com/feed.json');
      const assertion = expect(result).rejects.toThrow('timed out');
      await vi.advanceTimersByTimeAsync(15_000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it('extracts GitHub repositories from a validated RSS feed', async () => {
    const xml =
      '<rss><channel><item><link>https://github.com/owner/feed-repo</link></item></channel></rss>';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(xml, { status: 200 })));
    await expect(readExternalDiscoveryRssFeed('https://example.com/feed.xml')).resolves.toEqual([
      'owner/feed-repo',
    ]);
  });

  it('rejects an HTML page served at the RSS feed URL', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(new Response('<html><body>not a feed</body></html>', { status: 200 })),
    );
    await expect(readExternalDiscoveryRssFeed('https://example.com/feed.xml')).rejects.toThrow(
      'RSS or Atom',
    );
  });

  it('loads RSS feed repositories through the GitHub API', async () => {
    const xml =
      '<rss><channel><item><link>https://github.com/owner/rss-repo</link></item></channel></rss>';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(xml, { status: 200 })));
    const api = {
      getRepositoryDetails: vi
        .fn()
        .mockResolvedValue({ id: 7, name: 'rss-repo', full_name: 'owner/rss-repo' }),
    } as unknown as GitHubApiService;
    const result = await loadExternalDiscoveryFeed(
      'https://example.com/feed.xml',
      'external:rss-one',
      api,
      'rss',
    );
    expect(api.getRepositoryDetails).toHaveBeenCalledWith('owner', 'rss-repo', undefined);
    expect(result.repos).toMatchObject([{ id: 7, channel: 'external:rss-one', platform: 'All' }]);
  });

  it('passes an abort signal to GitHub detail requests', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ repositories: ['owner/repo'] }), { status: 200 }),
        ),
    );
    const controller = new AbortController();
    const api = {
      getRepositoryDetails: vi
        .fn()
        .mockResolvedValue({ id: 1, name: 'repo', full_name: 'owner/repo' }),
    } as unknown as GitHubApiService;
    await loadExternalDiscoveryFeed(
      'https://example.com/feed.json',
      'external:one',
      api,
      'json',
      controller.signal,
    );
    expect(api.getRepositoryDetails).toHaveBeenCalledWith('owner', 'repo', controller.signal);
  });

  it('stops issuing GitHub detail requests once the signal aborts', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            repositories: Array.from({ length: 10 }, (_, index) => `owner/repo-${index}`),
          }),
          { status: 200 },
        ),
      ),
    );
    const controller = new AbortController();
    const api = {
      getRepositoryDetails: vi.fn().mockImplementation(async () => {
        controller.abort();
        throw new DOMException('Aborted', 'AbortError');
      }),
    } as unknown as GitHubApiService;
    await expect(
      loadExternalDiscoveryFeed(
        'https://example.com/feed.json',
        'external:one',
        api,
        'json',
        controller.signal,
      ),
    ).rejects.toThrow();
    // 第一批 5 个并发请求已发出；中止后不再进入第二批
    expect(api.getRepositoryDetails).toHaveBeenCalledTimes(5);
  });

  it('batches 30 feed entries into 1 feed fetch and 1 POST /graphql call with preserved order and skipped missing entries', async () => {
    const names = Array.from({ length: 30 }, (_, index) => `owner${index}/repo-${index}`);
    const graphqlData: Record<string, unknown> = {};
    for (let i = 0; i < 30; i++) {
      // Skip indices 4 and 19 (deleted/inaccessible)
      graphqlData[`a${i}`] =
        i === 4 || i === 19
          ? null
          : {
              databaseId: 1000 + i,
              name: `repo-${i}`,
              nameWithOwner: `owner${i}/repo-${i}`,
              description: i === 0 ? null : `Repo ${i}`,
              url: `https://github.com/owner${i}/repo-${i}`,
              stargazerCount: 50 + i,
              forkCount: 5 + i,
              primaryLanguage: { name: 'TypeScript' },
              createdAt: '2025-01-01T00:00:00Z',
              updatedAt: '2026-01-01T00:00:00Z',
              pushedAt: '2026-01-02T00:00:00Z',
              repositoryTopics: { nodes: [] },
              owner: {
                login: `owner${i}`,
                avatarUrl: `https://avatars.githubusercontent.com/owner${i}`,
              },
              licenseInfo: { spdxId: 'MIT' },
              isArchived: false,
              isDisabled: false,
              isFork: false,
              isTemplate: false,
              issues: { totalCount: 0 },
              defaultBranchRef: { name: 'main' },
            };
    }

    const fetchMock = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === 'https://example.com/feed.json') {
        return new Response(JSON.stringify({ repositories: names }), { status: 200 });
      }
      if (url.endsWith('/graphql') && init?.method === 'POST') {
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({ data: graphqlData }),
        };
      }
      if (String(url).includes('/repos/')) {
        // GraphQL 返回 null 的两条（已删除）走 REST 复核后确认拿不到
        return {
          ok: false,
          status: 404,
          statusText: 'Not Found',
          headers: { get: () => null },
          json: async () => ({}),
        };
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const api = new GitHubApiService('token');
    const result = await loadExternalDiscoveryFeed(
      'https://example.com/feed.json',
      'external:batch',
      api,
    );

    const feedCalls = fetchMock.mock.calls.filter(
      ([url]) => String(url) === 'https://example.com/feed.json',
    );
    const graphqlCalls = fetchMock.mock.calls.filter(
      ([url, init]) =>
        String(url).endsWith('/graphql') && (init as RequestInit | undefined)?.method === 'POST',
    );
    const restRepoCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes('/repos/'));

    expect(feedCalls).toHaveLength(1);
    expect(graphqlCalls).toHaveLength(1);
    // GraphQL 为 null 的两条再做一次 REST 复核（改名仓库靠 301 救回），确认 404 后才跳过
    expect(restRepoCalls).toHaveLength(2);
    expect(result.repos).toHaveLength(28);
    expect(result.totalCount).toBe(28);
    expect(result.hasMore).toBe(false);
    expect(result.nextPageIndex).toBe(2);
    expect(result.repos[0]).toMatchObject({
      id: 1000,
      full_name: 'owner0/repo-0',
      description: null,
      rank: 1,
      channel: 'external:batch',
      platform: 'All',
    });
    // Verify original feed order is preserved after skipping index 4
    expect(result.repos[3].full_name).toBe('owner3/repo-3');
    expect(result.repos[3].rank).toBe(4);
    expect(result.repos[4].full_name).toBe('owner5/repo-5');
    expect(result.repos[4].rank).toBe(5);
    expect(result.repos[27].full_name).toBe('owner29/repo-29');
    expect(result.repos[27].rank).toBe(28);
  });

  it('skips GraphQL and falls back to bounded REST (max 5 concurrent) when unauthenticated', async () => {
    const names = Array.from({ length: 12 }, (_, index) => `owner${index}/repo-${index}`);
    let inFlight = 0;
    let maxInFlight = 0;
    let graphqlCalls = 0;
    let restCalls = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (url: string) => {
        if (url === 'https://example.com/feed.json') {
          return new Response(JSON.stringify({ repositories: names }), { status: 200 });
        }
        if (url.endsWith('/graphql')) {
          graphqlCalls++;
          throw new Error('Should not call GraphQL without auth');
        }
        restCalls++;
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 10));
        inFlight--;
        const match = url.match(/\/repos\/([^/]+)\/([^/]+)$/);
        const owner = match?.[1] ?? 'owner';
        const repo = match?.[2] ?? 'repo';
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({
            id: restCalls,
            name: repo,
            full_name: `${owner}/${repo}`,
            description: null,
            html_url: `https://github.com/${owner}/${repo}`,
            stargazers_count: 1,
            forks_count: 0,
            forks: 0,
            language: 'TypeScript',
            created_at: '2025-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
            pushed_at: '2026-01-02T00:00:00Z',
            topics: [],
            owner: { login: owner, avatar_url: '' },
          }),
        };
      }),
    );

    const api = new GitHubApiService('');
    const result = await loadExternalDiscoveryFeed(
      'https://example.com/feed.json',
      'external:unauth',
      api,
    );

    expect(graphqlCalls).toBe(0);
    expect(restCalls).toBe(12);
    expect(maxInFlight).toBeLessThanOrEqual(5);
    expect(result.repos).toHaveLength(12);
    expect(result.repos.map((r) => r.full_name)).toEqual(names);
  });

  it('falls back to bounded REST (max 5 concurrent) when graphqlFetchRepositories fails', async () => {
    const names = Array.from({ length: 12 }, (_, index) => `owner${index}/repo-${index}`);
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(new Response(JSON.stringify({ repositories: names }), { status: 200 })),
    );

    let inFlight = 0;
    let maxInFlight = 0;
    const getRepositoryDetails = vi.fn().mockImplementation(async (owner: string, repo: string) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlight--;
      return { id: 1, name: repo, full_name: `${owner}/${repo}` };
    });
    const graphqlFetchRepositories = vi
      .fn()
      .mockRejectedValue(new Error('GraphQL batch failed: proxy error'));
    const api = { graphqlFetchRepositories, getRepositoryDetails } as unknown as GitHubApiService;

    const result = await loadExternalDiscoveryFeed(
      'https://example.com/feed.json',
      'external:fallback',
      api,
    );

    expect(graphqlFetchRepositories).toHaveBeenCalledTimes(1);
    expect(getRepositoryDetails).toHaveBeenCalledTimes(12);
    expect(maxInFlight).toBeLessThanOrEqual(5);
    expect(result.repos.map((r) => r.full_name)).toEqual(names);
  });

  it('rethrows AbortError from graphqlFetchRepositories immediately without REST fallback', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ repositories: ['owner/repo'] }), { status: 200 }),
        ),
    );
    const controller = new AbortController();
    const graphqlFetchRepositories = vi.fn().mockImplementation(async () => {
      controller.abort();
      throw new DOMException('Aborted', 'AbortError');
    });
    const getRepositoryDetails = vi.fn();
    const api = { graphqlFetchRepositories, getRepositoryDetails } as unknown as GitHubApiService;

    await expect(
      loadExternalDiscoveryFeed(
        'https://example.com/feed.json',
        'external:abort',
        api,
        'json',
        controller.signal,
      ),
    ).rejects.toThrow();
    expect(getRepositoryDetails).not.toHaveBeenCalled();
  });

  it('rethrows GitHub rate-limit errors from graphqlFetchRepositories immediately without REST fallback', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ repositories: ['owner/repo'] }), { status: 200 }),
        ),
    );
    const graphqlFetchRepositories = vi
      .fn()
      .mockRejectedValue(new Error('GitHub API rate limit exceeded. Resets at later'));
    const getRepositoryDetails = vi.fn();
    const api = { graphqlFetchRepositories, getRepositoryDetails } as unknown as GitHubApiService;

    await expect(
      loadExternalDiscoveryFeed('https://example.com/feed.json', 'external:ratelimit', api),
    ).rejects.toThrow(/rate limit exceeded/i);
    expect(getRepositoryDetails).not.toHaveBeenCalled();
  });

  it('retries null GraphQL entries through REST and keeps renamed repositories in the feed', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ repositories: ['old-org/old-name'] }), { status: 200 }),
        ),
    );
    const graphqlFetchRepositories = vi
      .fn()
      .mockResolvedValue(new Map([['old-org/old-name', null]]));
    // REST /repos/old-org/old-name 会 301 到新名字，返回的是改名后的仓库
    const getRepositoryDetails = vi.fn().mockResolvedValue({
      id: 7,
      name: 'new-name',
      full_name: 'old-org/new-name',
      description: 'moved',
    });
    const api = { graphqlFetchRepositories, getRepositoryDetails } as unknown as GitHubApiService;

    const result = await loadExternalDiscoveryFeed(
      'https://example.com/feed.json',
      'external:renamed',
      api,
    );

    expect(getRepositoryDetails).toHaveBeenCalledWith('old-org', 'old-name', undefined);
    expect(result.repos.map((repo) => repo.full_name)).toEqual(['old-org/new-name']);
  });

  it('keeps already resolved entries when the REST recovery for null ones fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ repositories: ['owner0/repo-0', 'owner1/moved'] }), {
          status: 200,
        }),
      ),
    );
    const graphqlFetchRepositories = vi.fn().mockResolvedValue(
      new Map([
        ['owner0/repo-0', { id: 1, name: 'repo-0', full_name: 'owner0/repo-0', description: 'ok' }],
        ['owner1/moved', null],
      ]),
    );
    // 复核请求撞上限流：不该把整批已解析的条目一起丢掉
    const getRepositoryDetails = vi
      .fn()
      .mockRejectedValue(new Error('GitHub API rate limit exceeded. Resets at unknown'));
    const api = { graphqlFetchRepositories, getRepositoryDetails } as unknown as GitHubApiService;

    const result = await loadExternalDiscoveryFeed(
      'https://example.com/feed.json',
      'external:partial',
      api,
    );

    expect(result.repos.map((repo) => repo.full_name)).toEqual(['owner0/repo-0']);
  });

  it('skips the REST recovery when the quota is inside the low-quota wait window', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ repositories: ['owner0/repo-0', 'owner1/moved'] }), {
          status: 200,
        }),
      ),
    );
    const graphqlFetchRepositories = vi.fn().mockResolvedValue(
      new Map([
        ['owner0/repo-0', { id: 1, name: 'repo-0', full_name: 'owner0/repo-0', description: 'ok' }],
        ['owner1/moved', null],
      ]),
    );
    const getRepositoryDetails = vi.fn();
    const api = {
      graphqlFetchRepositories,
      getRepositoryDetails,
      isRateLimitLow: () => true,
    } as unknown as GitHubApiService;

    const result = await loadExternalDiscoveryFeed(
      'https://example.com/feed.json',
      'external:low-quota',
      api,
    );

    expect(getRepositoryDetails).not.toHaveBeenCalled();
    expect(result.repos.map((repo) => repo.full_name)).toEqual(['owner0/repo-0']);
  });

  it('throws the standard error when neither GraphQL nor the REST retry resolves the feed entries', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ repositories: ['owner/missing'] }), { status: 200 }),
        ),
    );
    const graphqlFetchRepositories = vi.fn().mockResolvedValue(new Map([['owner/missing', null]]));
    const getRepositoryDetails = vi
      .fn()
      .mockRejectedValue(new Error('GitHub API error: 404 Not Found'));
    const api = { graphqlFetchRepositories, getRepositoryDetails } as unknown as GitHubApiService;

    await expect(
      loadExternalDiscoveryFeed('https://example.com/feed.json', 'external:empty', api),
    ).rejects.toThrow('None of the feed repositories could be loaded from GitHub');
    // null 只代表"这一批没拿到"，改名/可访问性变化仍需 REST 复核一次
    expect(getRepositoryDetails).toHaveBeenCalledTimes(1);
  });
});

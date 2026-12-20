import { afterEach, describe, expect, it, vi } from 'vitest';
import { GitHubApiService } from './githubApi';

const RSS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <item>
    <title>owner/repo-a</title>
    <link>https://github.com/owner/repo-a</link>
    <description>&lt;h1&gt;README WALL OF TEXT&lt;/h1&gt; &lt;p&gt;Full readme content that must never become the description.&lt;/p&gt;</description>
  </item>
</channel></rss>`;

const apiRepoDetail = (description: string | null) => ({
  id: 5,
  stargazers_count: 10,
  forks_count: 2,
  forks: 2,
  language: 'TypeScript',
  description,
  topics: [],
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  pushed_at: '2026-01-02T00:00:00Z',
});

/**
 * Tests whether the given URL targets the mshibanami GitHub trending RSS feed.
 *
 * @param url - The URL string to test.
 * @returns True if the URL hostname matches mshibanami.github.io.
 */
const isRssFeedUrl = (url: string): boolean => {
  try {
    return new URL(url).hostname === 'mshibanami.github.io';
  } catch {
    return false;
  }
};

const graphqlRepoNode = (
  owner: string,
  name: string,
  id: number,
  description: string | null,
  overrides: Partial<{
    stargazerCount: number;
    forkCount: number;
    language: string | null;
    topics: string[];
  }> = {},
) => ({
  databaseId: id,
  name,
  nameWithOwner: `${owner}/${name}`,
  description,
  url: `https://github.com/${owner}/${name}`,
  stargazerCount: overrides.stargazerCount ?? 10,
  forkCount: overrides.forkCount ?? 2,
  primaryLanguage: (overrides.language ?? 'TypeScript') ? { name: overrides.language ?? 'TypeScript' } : null,
  createdAt: '2025-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  pushedAt: '2026-01-02T00:00:00Z',
  repositoryTopics: {
    nodes: (overrides.topics ?? ['cli', 'dev']).map((topicName) => ({ topic: { name: topicName } })),
  },
  owner: { login: owner, avatarUrl: `https://avatars.githubusercontent.com/${owner}` },
  licenseInfo: { spdxId: 'MIT' },
  isArchived: false,
  isDisabled: false,
  isFork: false,
  isTemplate: false,
  issues: { totalCount: 3 },
  defaultBranchRef: { name: 'main' },
});

const buildRssXml = (count: number): string => {
  const items = Array.from({ length: count }, (_, index) => `
  <item>
    <title>owner${index}/repo-${index}</title>
    <link>https://github.com/owner${index}/repo-${index}</link>
    <description>&lt;p&gt;⭐ ${index + 1} | 🍴 ${index}&lt;/p&gt; &lt;h1&gt;README WALL ${index}&lt;/h1&gt;</description>
  </item>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>${items}</channel></rss>`;
};

const stubFetch = (apiDescription: string | null) => {
  const fetchMock = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
    if (isRssFeedUrl(url)) {
      return { ok: true, status: 200, text: async () => RSS_XML };
    }
    if (url.endsWith('/graphql') && init?.method === 'POST') {
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          data: {
            a0: graphqlRepoNode('owner', 'repo-a', 5, apiDescription, { topics: [] }),
          },
        }),
      };
    }
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => apiRepoDetail(apiDescription),
    };
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

describe('GitHubApiService.searchTrending description source', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const RSS_WITH_COUNTS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <item>
    <title>owner/repo-a</title>
    <link>https://github.com/owner/repo-a</link>
    <description>&lt;p&gt;⭐ 1,234 | 🍴 456&lt;/p&gt; &lt;h1&gt;README WALL OF TEXT&lt;/h1&gt;</description>
  </item>
</channel></rss>`;

  it('enriches the description via the GitHub API even when RSS provides non-zero stars and forks', async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (isRssFeedUrl(url)) {
        return { ok: true, status: 200, text: async () => RSS_WITH_COUNTS_XML };
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => apiRepoDetail('Real description'),
      };
    });
    vi.stubGlobal('fetch', fetchMock);
    const service = new GitHubApiService('token');

    const result = await service.searchTrending(10, 'weekly');

    expect(result).toHaveLength(1);
    // stars/forks 非零也必须补全描述
    expect(result[0].description).toBe('Real description');
    // API 补全确实执行（stars 被响应值覆盖）
    expect(result[0].stargazers_count).toBe(10);
  });
});

describe('GitHubApiService.getTrendingRepositories description source', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('never uses the RSS README text as the repo description when GitHub has none', async () => {
    stubFetch(null);
    const service = new GitHubApiService('token');

    const result = await service.getTrendingRepositories('All', 1, 20, 'weekly');

    expect(result.repos).toHaveLength(1);
    expect(result.repos[0].full_name).toBe('owner/repo-a');
    expect(result.repos[0].description).toBeNull();
    // 其他字段仍由 GitHub API 正常补全
    expect(result.repos[0].stargazers_count).toBe(10);
    expect(result.repos[0].language).toBe('TypeScript');
    expect(result.repos[0].metadataHydrated).toBe(true);
    expect(result.hydrationStatus).toBe('full');
    expect(result.hydrationReason).toBeUndefined();
  });

  it('takes the description from the GitHub API when it exists', async () => {
    stubFetch('Real description');
    const service = new GitHubApiService('token');

    const result = await service.getTrendingRepositories('All', 1, 20, 'weekly');

    expect(result.repos[0].description).toBe('Real description');
  });

  it('batches 20 RSS items into 1 RSS fetch and 1 POST /graphql call with zero GET /repos/* calls', async () => {
    const rssXml = buildRssXml(20);
    const graphqlData: Record<string, unknown> = {};
    for (let i = 0; i < 20; i++) {
      // Make index 19 missing (null) to verify partial-failure retention of RSS fallback fields
      graphqlData[`a${i}`] = i === 19
        ? null
        : graphqlRepoNode(`owner${i}`, `repo-${i}`, 100 + i, i % 2 === 0 ? null : `Desc ${i}`, {
            stargazerCount: 500 + i,
            forkCount: 50 + i,
            language: i % 3 === 0 ? 'Rust' : 'TypeScript',
            topics: [`topic-${i}`],
          });
    }

    const fetchMock = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (isRssFeedUrl(url)) {
        return { ok: true, status: 200, text: async () => rssXml };
      }
      if (url.endsWith('/graphql') && init?.method === 'POST') {
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({ data: graphqlData }),
        };
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const service = new GitHubApiService('token');
    const result = await service.getTrendingRepositories('All', 1, 20, 'weekly');

    const rssCalls = fetchMock.mock.calls.filter(([url]) => isRssFeedUrl(String(url)));
    const graphqlCalls = fetchMock.mock.calls.filter(
      ([url, init]) => String(url).endsWith('/graphql') && (init as RequestInit | undefined)?.method === 'POST',
    );
    const restRepoCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes('/repos/'));

    expect(rssCalls).toHaveLength(1);
    expect(graphqlCalls).toHaveLength(1);
    expect(restRepoCalls).toHaveLength(0);
    expect(result.repos).toHaveLength(20);
    expect(result.hasMore).toBe(false);
    expect(result.nextPageIndex).toBe(2);
    expect(result.totalCount).toBe(20);

    // Verify exact fields including null description (never RSS README)
    expect(result.repos[0]).toMatchObject({
      id: 100,
      name: 'repo-0',
      full_name: 'owner0/repo-0',
      description: null,
      stargazers_count: 500,
      forks_count: 50,
      forks: 50,
      language: 'Rust',
      topics: ['topic-0'],
      created_at: '2025-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      pushed_at: '2026-01-02T00:00:00Z',
      rank: 1,
      channel: 'trending',
      platform: 'All',
    });
    expect(result.repos[1].description).toBe('Desc 1');
    // Partial failure retains RSS-parsed fallback fields
    expect(result.repos[19]).toMatchObject({
      id: 0,
      full_name: 'owner19/repo-19',
      description: null,
      stargazers_count: 20,
      forks_count: 19,
      rank: 20,
      metadataHydrated: false,
    });
    expect(result.repos[0].metadataHydrated).toBe(true);
    expect(result.hydrationStatus).toBe('partial');
    expect(result.hydrationReason).toBe('partial-error');
  });

  it('skips GraphQL and falls back to bounded REST (max 5 concurrent) when unauthenticated', async () => {
    const rssXml = buildRssXml(12);
    let inFlight = 0;
    let maxInFlight = 0;
    let graphqlCalls = 0;
    let restCalls = 0;

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (isRssFeedUrl(url)) {
        return { ok: true, status: 200, text: async () => rssXml };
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
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => apiRepoDetail('REST description'),
      };
    });
    vi.stubGlobal('fetch', fetchMock);

    const service = new GitHubApiService('');
    const result = await service.getTrendingRepositories('All', 1, 20, 'weekly');

    expect(graphqlCalls).toBe(0);
    expect(restCalls).toBe(12);
    expect(maxInFlight).toBeLessThanOrEqual(5);
    expect(result.repos).toHaveLength(12);
    expect(result.repos[0].description).toBe('REST description');
  });

  it('falls back to bounded REST (max 5 concurrent) when graphqlFetchRepositories fails', async () => {
    const rssXml = buildRssXml(12);
    let inFlight = 0;
    let maxInFlight = 0;
    let restCalls = 0;

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (isRssFeedUrl(url)) {
        return { ok: true, status: 200, text: async () => rssXml };
      }
      if (url.endsWith('/graphql')) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({ data: null, errors: [{ message: 'Proxy unsupported' }] }),
        };
      }
      restCalls++;
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlight--;
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => apiRepoDetail(null),
      };
    });
    vi.stubGlobal('fetch', fetchMock);

    const service = new GitHubApiService('token');
    const result = await service.getTrendingRepositories('All', 1, 20, 'weekly');

    expect(restCalls).toBe(12);
    expect(maxInFlight).toBeLessThanOrEqual(5);
    expect(result.repos).toHaveLength(12);
    expect(result.repos[0].description).toBeNull();
  });

  it('skips the REST fallback when remaining quota is below the low-quota wait threshold', async () => {
    const rssXml = buildRssXml(12);
    let graphqlCalls = 0;
    let restCalls = 0;
    // 预检阈值是 remaining < 100 且已知 reset 时间：这时 makeRequest 会一直等到
    // X-RateLimit-Reset，兜底池的后续波次会把发现页卡在加载中（最长 1 小时）。
    const resetEpoch = String(Math.floor(Date.now() / 1000) + 3600);
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string) => {
      if (isRssFeedUrl(url)) {
        return { ok: true, status: 200, text: async () => rssXml };
      }
      if (url.endsWith('/graphql')) {
        graphqlCalls++;
        return {
          ok: true,
          status: 200,
          headers: {
            get: (name: string) => (name === 'X-RateLimit-Remaining' ? '60' : name === 'X-RateLimit-Reset' ? resetEpoch : null),
          },
          json: async () => ({ data: null, errors: [{ message: 'Proxy unsupported' }] }),
        };
      }
      restCalls++;
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => apiRepoDetail('REST description') };
    }));
    const service = new GitHubApiService('token');

    const result = await service.getTrendingRepositories('All', 1, 20, 'weekly');

    expect(graphqlCalls).toBe(1);
    expect(restCalls).toBe(0);
    expect(result.repos).toHaveLength(12);
    // 未补全时保留 RSS 数据；description 仍为 null，不回退 RSS README
    expect(result.repos[0].description).toBeNull();
    expect(result.repos[0].metadataHydrated).toBe(false);
    expect(result.hydrationStatus).toBe('degraded');
    expect(result.hydrationReason).toBe('rate-limit');
  });

  it('returns degraded status with api-error reason when both GraphQL and REST fail', async () => {
    const rssXml = buildRssXml(3);
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string) => {
      if (isRssFeedUrl(url)) {
        return { ok: true, status: 200, text: async () => rssXml };
      }
      if (url.endsWith('/graphql')) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({ data: null, errors: [{ message: 'GraphQL unavailable' }] }),
        };
      }
      return {
        ok: false,
        status: 404,
        statusText: 'Not Found',
        headers: { get: () => null },
        json: async () => ({ message: 'Not Found' }),
      };
    }));

    const service = new GitHubApiService('token');
    const result = await service.getTrendingRepositories('All', 1, 20, 'weekly');

    expect(result.repos).toHaveLength(3);
    expect(result.repos.every(repo => repo.metadataHydrated === false)).toBe(true);
    expect(result.hydrationStatus).toBe('degraded');
    expect(result.hydrationReason).toBe('api-error');
  });

  it('rethrows AbortError immediately without falling back to REST', async () => {
    const rssXml = buildRssXml(5);
    let restCalls = 0;
    const controller = new AbortController();

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (isRssFeedUrl(url)) {
        return { ok: true, status: 200, text: async () => rssXml };
      }
      if (url.endsWith('/graphql')) {
        controller.abort();
        throw new DOMException('Aborted', 'AbortError');
      }
      restCalls++;
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => apiRepoDetail(null) };
    });
    vi.stubGlobal('fetch', fetchMock);

    const service = new GitHubApiService('token');
    await expect(service.getTrendingRepositories('All', 1, 20, 'weekly', controller.signal))
      .rejects.toThrow();
    expect(restCalls).toBe(0);
  });

  it('rethrows GitHub rate-limit errors immediately without falling back to REST', async () => {
    const rssXml = buildRssXml(5);
    let restCalls = 0;

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (isRssFeedUrl(url)) {
        return { ok: true, status: 200, text: async () => rssXml };
      }
      if (url.endsWith('/graphql')) {
        return {
          ok: false,
          status: 403,
          statusText: 'Forbidden',
          headers: { get: (h: string) => (h === 'X-RateLimit-Remaining' ? '0' : null) },
          clone: () => ({ json: async () => ({ message: 'API rate limit exceeded' }) }),
        };
      }
      restCalls++;
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => apiRepoDetail(null) };
    });
    vi.stubGlobal('fetch', fetchMock);

    const service = new GitHubApiService('token');
    await expect(service.getTrendingRepositories('All', 1, 20, 'weekly'))
      .rejects.toThrow(/rate limit exceeded/i);
    expect(restCalls).toBe(0);
  });
});

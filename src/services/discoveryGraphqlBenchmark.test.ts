import { afterEach, describe, expect, it, vi } from 'vitest';
import { GitHubApiService } from './githubApi';
import { loadExternalDiscoveryFeed } from './externalDiscoveryFeed';

const SIMULATED_RTT_MS = 25;
const PRIOR_TRENDING_SLEEP_MS = 80;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const isRssFeedUrl = (url: string): boolean => {
  try {
    return new URL(url).hostname === 'mshibanami.github.io';
  } catch {
    return false;
  }
};

const makeRssXml = (count: number): string => {
  const items = Array.from(
    { length: count },
    (_, i) => `
  <item>
    <title>org${i}/repo-${i}</title>
    <link>https://github.com/org${i}/repo-${i}</link>
    <description>&lt;p&gt;⭐ ${i + 10} | 🍴 ${i + 1}&lt;/p&gt;</description>
  </item>`,
  ).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>${items}</channel></rss>`;
};

const makeGraphqlBatchData = (count: number) => {
  const data: Record<string, unknown> = {};
  for (let i = 0; i < count; i++) {
    data[`a${i}`] = {
      databaseId: i + 1,
      name: `repo-${i}`,
      nameWithOwner: `org${i}/repo-${i}`,
      description: `Description ${i}`,
      url: `https://github.com/org${i}/repo-${i}`,
      stargazerCount: 100 + i,
      forkCount: 10 + i,
      primaryLanguage: { name: 'TypeScript' },
      createdAt: '2025-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      pushedAt: '2026-01-02T00:00:00Z',
      repositoryTopics: { nodes: [{ topic: { name: 'tools' } }] },
      owner: { login: `org${i}`, avatarUrl: `https://avatars.githubusercontent.com/org${i}` },
      licenseInfo: { spdxId: 'MIT' },
      isArchived: false,
      isDisabled: false,
      isFork: false,
      isTemplate: false,
      issues: { totalCount: 1 },
      defaultBranchRef: { name: 'main' },
    };
  }
  return data;
};

describe('Discovery GraphQL batching before-and-after benchmark', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('Trending 20 repos: cuts GitHub requests from 20 to 1 and removes the 80ms post-request sleep', async () => {
    vi.useFakeTimers();

    // Baseline: prior REST waterfall (20 concurrent GET /repos/* + 80ms sleep)
    let baselineRestCount = 0;
    const baselineStart = Date.now();
    const baselinePromise = Promise.all(
      Array.from({ length: 20 }, async () => {
        baselineRestCount++;
        await delay(SIMULATED_RTT_MS);
        await delay(PRIOR_TRENDING_SLEEP_MS);
      }),
    );
    await vi.runAllTimersAsync();
    await baselinePromise;
    const baselineDurationMs = Date.now() - baselineStart;

    // After: getTrendingRepositories with graphqlFetchRepositories
    let rssFetchCount = 0;
    let graphqlCount = 0;
    let restCount = 0;
    const rssXml = makeRssXml(20);
    const graphqlData = makeGraphqlBatchData(20);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
        if (isRssFeedUrl(url)) {
          rssFetchCount++;
          return { ok: true, status: 200, text: async () => rssXml };
        }
        if (url.endsWith('/graphql') && init?.method === 'POST') {
          graphqlCount++;
          await delay(SIMULATED_RTT_MS);
          return {
            ok: true,
            status: 200,
            headers: { get: () => null },
            json: async () => ({ data: graphqlData }),
          };
        }
        restCount++;
        await delay(SIMULATED_RTT_MS);
        return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) };
      }),
    );

    const service = new GitHubApiService('test-token');
    const afterStart = Date.now();
    let afterDurationMs = -1;
    const afterPromise = service.getTrendingRepositories('All', 1, 20, 'weekly').then((res) => {
      afterDurationMs = Date.now() - afterStart;
      return res;
    });
    await vi.advanceTimersByTimeAsync(SIMULATED_RTT_MS);
    const result = await afterPromise;

    expect(result.repos).toHaveLength(20);
    expect(baselineRestCount).toBe(20);
    expect(rssFetchCount).toBe(1);
    expect(graphqlCount).toBe(1);
    expect(restCount).toBe(0);
    // Baseline: 25ms RTT + 80ms sleep = 105ms; After: 25ms RTT + 0ms sleep = 25ms
    expect(baselineDurationMs).toBe(SIMULATED_RTT_MS + PRIOR_TRENDING_SLEEP_MS);
    expect(afterDurationMs).toBe(SIMULATED_RTT_MS);
    expect(afterDurationMs).toBeLessThan(baselineDurationMs);
  });

  it('External feed 30 repos: cuts GitHub requests from 30 (6 waves of 5) to 1 and removes 5 sequential round-trips', async () => {
    vi.useFakeTimers();
    const repoNames = Array.from({ length: 30 }, (_, i) => `org${i}/repo-${i}`);

    // Baseline: prior REST waves (6 sequential waves of 5 concurrent GET /repos/*)
    let baselineRestCount = 0;
    const baselineStart = Date.now();
    const baselinePromise = (async () => {
      for (let start = 0; start < repoNames.length; start += 5) {
        await Promise.all(
          repoNames.slice(start, start + 5).map(async () => {
            baselineRestCount++;
            await delay(SIMULATED_RTT_MS);
          }),
        );
      }
    })();
    await vi.runAllTimersAsync();
    await baselinePromise;
    const baselineDurationMs = Date.now() - baselineStart;

    // After: loadExternalDiscoveryFeed with graphqlFetchRepositories
    let feedFetchCount = 0;
    let graphqlCount = 0;
    let restCount = 0;
    const graphqlData = makeGraphqlBatchData(30);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
        if (url === 'https://example.com/feed.json') {
          feedFetchCount++;
          return new Response(JSON.stringify({ repositories: repoNames }), { status: 200 });
        }
        if (url.endsWith('/graphql') && init?.method === 'POST') {
          graphqlCount++;
          await delay(SIMULATED_RTT_MS);
          return {
            ok: true,
            status: 200,
            headers: { get: () => null },
            json: async () => ({ data: graphqlData }),
          };
        }
        restCount++;
        await delay(SIMULATED_RTT_MS);
        return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) };
      }),
    );

    const api = new GitHubApiService('test-token');
    const afterStart = Date.now();
    let afterDurationMs = -1;
    const afterPromise = loadExternalDiscoveryFeed(
      'https://example.com/feed.json',
      'external:bench',
      api,
    ).then((res) => {
      afterDurationMs = Date.now() - afterStart;
      return res;
    });
    await vi.advanceTimersByTimeAsync(SIMULATED_RTT_MS);
    const result = await afterPromise;

    expect(result.repos).toHaveLength(30);
    expect(baselineRestCount).toBe(30);
    expect(feedFetchCount).toBe(1);
    expect(graphqlCount).toBe(1);
    expect(restCount).toBe(0);
    // Baseline: 6 waves * 25ms = 150ms; After: 1 GraphQL call = 25ms
    expect(baselineDurationMs).toBe(SIMULATED_RTT_MS * 6);
    expect(afterDurationMs).toBe(SIMULATED_RTT_MS);
    expect(afterDurationMs).toBeLessThan(baselineDurationMs);
  });
});

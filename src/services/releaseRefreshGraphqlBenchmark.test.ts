import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Repository, Release } from '../types';
import { GitHubApiService, type LocalReleaseSnapshot } from './githubApi';

const SIMULATED_RTT_MS = 200;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const makeSyncedRepositories = (count: number): Repository[] =>
  Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    name: `repo-${i}`,
    full_name: `org/repo-${i}`,
    description: null,
    html_url: `https://github.com/org/repo-${i}`,
    stargazers_count: 10,
    forks_count: 1,
    forks: 1,
    language: 'TypeScript',
    created_at: '2025-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    pushed_at: '2026-01-01T00:00:00.000Z',
    owner: { login: 'org', avatar_url: 'https://avatars.githubusercontent.com/org' },
    topics: [],
    has_fetched_releases: true,
    last_release_fetch_time: '2026-01-05T00:00:00.000Z',
  }));

const makeLocalSnapshots = (repos: Repository[]): Map<string, LocalReleaseSnapshot> => {
  const map = new Map<string, LocalReleaseSnapshot>();
  for (const repo of repos) {
    map.set(repo.full_name.toLowerCase(), {
      id: repo.id * 100,
      tag_name: 'v1.0.0',
      name: 'Release 1.0.0',
      body: 'Stable notes',
      published_at: '2026-01-03T00:00:00.000Z',
      prerelease: false,
      assets: [
        {
          name: 'app.dmg',
          size: 1024,
          updated_at: '2026-01-03T00:00:00.000Z',
        },
      ],
    });
  }
  return map;
};

const parseGraphqlBatchAliases = (
  query: string,
): Array<{ alias: string; owner: string; name: string }> => {
  const matches: Array<{ alias: string; owner: string; name: string }> = [];
  const pattern = /(a\d+):\s*repository\(owner:\s*"([^"]+)",\s*name:\s*"([^"]+)"\)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(query)) !== null) {
    matches.push({ alias: match[1], owner: match[2], name: match[3] });
  }
  return matches;
};

const makeRestReleasePayload = (
  repoIndex: number,
  changed: boolean,
): Array<Partial<Release> & { draft: boolean }> => {
  if (changed) {
    return [
      {
        id: (repoIndex + 1) * 100 + 1,
        tag_name: 'v1.1.0',
        name: 'Release 1.1.0',
        body: 'New release notes',
        published_at: '2026-01-06T00:00:00Z',
        html_url: `https://github.com/org/repo-${repoIndex}/releases/tag/v1.1.0`,
        zipball_url: `https://api.github.com/repos/org/repo-${repoIndex}/zipball/v1.1.0`,
        tarball_url: `https://api.github.com/repos/org/repo-${repoIndex}/tarball/v1.1.0`,
        prerelease: false,
        draft: false,
        assets: [
          {
            id: 10_000 + repoIndex,
            name: 'app.dmg',
            size: 2048,
            download_count: 1,
            browser_download_url: `https://example.com/repo-${repoIndex}.dmg`,
            content_type: 'application/octet-stream',
            created_at: '2026-01-06T00:00:00Z',
            updated_at: '2026-01-06T00:00:00Z',
          },
        ],
      },
      {
        id: (repoIndex + 1) * 100,
        tag_name: 'v1.0.0',
        name: 'Release 1.0.0',
        body: 'Stable notes',
        published_at: '2026-01-03T00:00:00Z',
        html_url: `https://github.com/org/repo-${repoIndex}/releases/tag/v1.0.0`,
        prerelease: false,
        draft: false,
        assets: [],
      },
    ];
  }
  return [
    {
      id: (repoIndex + 1) * 100,
      tag_name: 'v1.0.0',
      name: 'Release 1.0.0',
      body: 'Stable notes',
      published_at: '2026-01-03T00:00:00Z',
      html_url: `https://github.com/org/repo-${repoIndex}/releases/tag/v1.0.0`,
      prerelease: false,
      draft: false,
      assets: [
        {
          id: 10_000 + repoIndex,
          name: 'app.dmg',
          size: 1024,
          download_count: 1,
          browser_download_url: `https://example.com/repo-${repoIndex}.dmg`,
          content_type: 'application/octet-stream',
          created_at: '2026-01-03T00:00:00Z',
          updated_at: '2026-01-03T00:00:00Z',
        },
      ],
    },
  ];
};

describe('Release refresh GraphQL pre-filter before-and-after benchmark', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const runSteadyStateScenario = async (repoCount: number, changedCount: number) => {
    vi.useFakeTimers();

    const repos = makeSyncedRepositories(repoCount);
    const localSnapshots = makeLocalSnapshots(repos);
    const changedRepoIndices = new Set(Array.from({ length: changedCount }, (_, i) => i));

    const installMockFetch = () => {
      let graphqlCount = 0;
      let restCount = 0;

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL, init?: RequestInit) => {
          const pathname = new URL(String(input)).pathname;
          await delay(SIMULATED_RTT_MS);

          if (pathname === '/graphql' && init?.method === 'POST') {
            graphqlCount++;
            const parsedBody = JSON.parse(String(init.body ?? '{}')) as { query?: string };
            const aliases = parseGraphqlBatchAliases(parsedBody.query ?? '');
            const data: Record<string, unknown> = {};
            for (const { alias, name } of aliases) {
              const idx = Number(name.replace('repo-', ''));
              const isChanged = changedRepoIndices.has(idx);
              const releaseNode = isChanged
                ? {
                    databaseId: (idx + 1) * 100 + 1,
                    tagName: 'v1.1.0',
                    name: 'Release 1.1.0',
                    description: 'New release notes',
                    publishedAt: '2026-01-06T00:00:00Z',
                    updatedAt: '2026-01-06T00:00:00Z',
                    isDraft: false,
                    isPrerelease: false,
                    releaseAssets: {
                      totalCount: 1,
                      nodes: [{ name: 'app.dmg', size: 2048, updatedAt: '2026-01-06T00:00:00Z' }],
                    },
                  }
                : {
                    databaseId: (idx + 1) * 100,
                    tagName: 'v1.0.0',
                    name: 'Release 1.0.0',
                    description: 'Stable notes',
                    publishedAt: '2026-01-03T00:00:00Z',
                    updatedAt: '2026-01-03T00:00:00Z',
                    isDraft: false,
                    isPrerelease: false,
                    releaseAssets: {
                      totalCount: 1,
                      nodes: [{ name: 'app.dmg', size: 1024, updatedAt: '2026-01-03T00:00:00Z' }],
                    },
                  };
              data[alias] = {
                latestRelease: releaseNode,
                releases: { nodes: [releaseNode] },
              };
            }
            return new Response(JSON.stringify({ data }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }

          const repoMatch = /^\/repos\/org\/repo-(\d+)\/releases$/.exec(pathname);
          if (repoMatch) {
            restCount++;
            const idx = Number(repoMatch[1]);
            return new Response(
              JSON.stringify(makeRestReleasePayload(idx, changedRepoIndices.has(idx))),
              {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              },
            );
          }

          throw new Error(`Unexpected request path: ${pathname}`);
        }),
      );

      return {
        getCounts: () => ({ graphqlCount, restCount, totalCount: graphqlCount + restCount }),
      };
    };

    // Baseline: per-repo REST waterfall (canUseGraphQL() === false)
    const baselineCounters = installMockFetch();
    const baselineService = new GitHubApiService('');
    const baselineStart = Date.now();
    let baselineDurationMs = -1;
    const baselinePromise = baselineService
      .getMultipleRepositoryReleases(repos, {
        includePreRelease: true,
        refreshExistingAssets: true,
        localLatestReleasesByRepo: localSnapshots,
      })
      .then((res) => {
        baselineDurationMs = Date.now() - baselineStart;
        return res;
      });
    await vi.runAllTimersAsync();
    const baselineResult = await baselinePromise;
    const baselineCounts = baselineCounters.getCounts();

    // After: GraphQL batch pre-filter + targeted REST hydration
    const afterCounters = installMockFetch();
    const afterService = new GitHubApiService('test-token');
    const afterStart = Date.now();
    let afterDurationMs = -1;
    const afterPromise = afterService
      .getMultipleRepositoryReleases(repos, {
        includePreRelease: true,
        refreshExistingAssets: true,
        localLatestReleasesByRepo: localSnapshots,
      })
      .then((res) => {
        afterDurationMs = Date.now() - afterStart;
        return res;
      });
    await vi.runAllTimersAsync();
    const afterResult = await afterPromise;
    const afterCounts = afterCounters.getCounts();

    return {
      baselineResult,
      baselineDurationMs,
      baselineCounts,
      afterResult,
      afterDurationMs,
      afterCounts,
    };
  };

  it('100 synced repos (3 changed): reduces total HTTP requests and simulated wall-clock duration by >= 80%', async () => {
    const {
      baselineResult,
      baselineDurationMs,
      baselineCounts,
      afterResult,
      afterDurationMs,
      afterCounts,
    } = await runSteadyStateScenario(100, 3);

    expect(baselineResult.releases).toHaveLength(3);
    expect(afterResult.releases).toHaveLength(3);
    expect(afterResult.failedRepos).toEqual([]);

    expect(baselineCounts.graphqlCount).toBe(0);
    expect(baselineCounts.restCount).toBe(100);
    expect(afterCounts.graphqlCount).toBeGreaterThan(0);
    expect(afterCounts.restCount).toBe(3);

    const requestReduction =
      (baselineCounts.totalCount - afterCounts.totalCount) / baselineCounts.totalCount;
    const durationReduction = (baselineDurationMs - afterDurationMs) / baselineDurationMs;

    expect(requestReduction).toBeGreaterThanOrEqual(0.8);
    expect(durationReduction).toBeGreaterThanOrEqual(0.8);
  });

  it('200 synced repos (5 changed): completes in <= 15 requests and < 4s at 200ms RTT with >= 80% reduction', async () => {
    const {
      baselineResult,
      baselineDurationMs,
      baselineCounts,
      afterResult,
      afterDurationMs,
      afterCounts,
    } = await runSteadyStateScenario(200, 5);

    expect(baselineResult.releases).toHaveLength(5);
    expect(afterResult.releases).toHaveLength(5);
    expect(afterResult.failedRepos).toEqual([]);

    expect(baselineCounts.graphqlCount).toBe(0);
    expect(baselineCounts.restCount).toBe(200);
    expect(baselineDurationMs).toBeGreaterThanOrEqual(23_000);

    expect(afterCounts.graphqlCount).toBe(5);
    expect(afterCounts.restCount).toBe(5);
    expect(afterCounts.totalCount).toBeLessThanOrEqual(15);
    expect(afterDurationMs).toBeLessThan(4_000);

    const requestReduction =
      (baselineCounts.totalCount - afterCounts.totalCount) / baselineCounts.totalCount;
    const durationReduction = (baselineDurationMs - afterDurationMs) / baselineDurationMs;

    expect(requestReduction).toBeGreaterThanOrEqual(0.8);
    expect(durationReduction).toBeGreaterThanOrEqual(0.8);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Repository } from '../types';
import { GitHubApiService } from './githubApi';
import { indexAllRepos } from './vectorSearchService';

const SIMULATED_GITHUB_RTT_MS = 25;
const SIMULATED_EMBED_RTT_MS = 20;
const SIMULATED_UPSERT_RTT_MS = 10;
const README_RAW_BYTES = 16_000;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const makeRepository = (id: number): Repository => ({
  id,
  name: `repo-${id}`,
  full_name: `org${id}/repo-${id}`,
  description: `Repository ${id}`,
  html_url: `https://github.com/org${id}/repo-${id}`,
  stargazers_count: 100 + id,
  forks_count: 10,
  forks: 10,
  language: 'TypeScript',
  created_at: '2025-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  pushed_at: '2026-01-02T00:00:00.000Z',
  owner: {
    login: `org${id}`,
    avatar_url: `https://avatars.githubusercontent.com/org${id}`,
  },
  topics: ['tools'],
  analyzed_at: '2026-01-03T00:00:00.000Z',
});

describe('Vector README GraphQL per-batch streaming before-and-after benchmark', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('1,000 standard repos (batchSize=32): cuts GitHub requests from 1,000 REST to 32 GraphQL, drops time-to-first-embedding, and bounds peak README bytes', async () => {
    vi.useFakeTimers();
    const REPO_COUNT = 1000;
    const BATCH_SIZE = 32;
    const repos = Array.from({ length: REPO_COUNT }, (_, i) => makeRepository(i + 1));
    const sampleReadme = `# Repo\n${'a'.repeat(README_RAW_BYTES - 7)}`;

    // ------------------------------------------------------------
    // Baseline: prior whole-collection REST pre-fetch in 5-repo barriers + full readmeCache
    // ------------------------------------------------------------
    let baselineRestRequests = 0;
    let baselineFirstEmbedAtMs = -1;
    let baselinePeakReadmeBytes = 0;
    const baselineStart = Date.now();
    const baselinePromise = (async () => {
      const readmeCache = new Map<string, string>();
      for (let i = 0; i < repos.length; i += 5) {
        const chunk = repos.slice(i, i + 5);
        await Promise.all(
          chunk.map(async (repo) => {
            baselineRestRequests++;
            await delay(SIMULATED_GITHUB_RTT_MS);
            readmeCache.set(repo.full_name, sampleReadme);
          }),
        );
        baselinePeakReadmeBytes = Math.max(
          baselinePeakReadmeBytes,
          readmeCache.size * sampleReadme.length,
        );
      }
      for (let i = 0; i < repos.length; i += BATCH_SIZE) {
        if (baselineFirstEmbedAtMs < 0) baselineFirstEmbedAtMs = Date.now() - baselineStart;
        await delay(SIMULATED_EMBED_RTT_MS);
        await delay(SIMULATED_UPSERT_RTT_MS);
      }
    })();
    await vi.runAllTimersAsync();
    await baselinePromise;
    const baselineTotalMs = Date.now() - baselineStart;

    // ------------------------------------------------------------
    // After: per-batch GraphQL README streaming via graphqlFetchRepositoryReadmes
    // ------------------------------------------------------------
    let afterGraphqlRequests = 0;
    let afterRestRequests = 0;
    let afterFirstEmbedAtMs = -1;
    let afterPeakReadmeBytes = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const pathname = new URL(String(input)).pathname;
        if (pathname === '/graphql' && init?.method === 'POST') {
          afterGraphqlRequests++;
          const parsed = JSON.parse(String(init.body)) as { query: string };
          const aliases = [...parsed.query.matchAll(/\ba(\d+): repository/g)];
          const data: Record<string, unknown> = {};
          for (const [, idxStr] of aliases) {
            data[`a${idxStr}`] = {
              readmeMd: { text: sampleReadme },
              readmeLowerMd: null,
              readmeUpperMd: null,
              readmeRst: null,
              readmePlain: null,
              rootTree: { entries: [{ name: 'README.md', type: 'blob' }] },
            };
          }
          await delay(SIMULATED_GITHUB_RTT_MS);
          return new Response(JSON.stringify({ data }), { status: 200 });
        }
        afterRestRequests++;
        await delay(SIMULATED_GITHUB_RTT_MS);
        return new Response(JSON.stringify({}), { status: 200 });
      }),
    );

    const githubApi = new GitHubApiService('test-token');
    const afterStart = Date.now();
    const readmeBatchFetcher = async (fullNames: string[], signal?: AbortSignal) => {
      const batchMap = await githubApi.graphqlFetchRepositoryReadmes(fullNames, { signal });
      let batchBytes = 0;
      for (const value of batchMap.values()) {
        batchBytes += value.length;
      }
      afterPeakReadmeBytes = Math.max(afterPeakReadmeBytes, batchBytes);
      return batchMap;
    };

    const embeddingClient = {
      embed: vi.fn(async (texts: string[]) => {
        if (afterFirstEmbedAtMs < 0) afterFirstEmbedAtMs = Date.now() - afterStart;
        await delay(SIMULATED_EMBED_RTT_MS);
        return texts.map((_, i) => [i, i + 1, i + 2]);
      }),
    } as unknown as Parameters<typeof indexAllRepos>[1];

    const vectorService = {
      upsert: vi.fn(async (vectors: Array<{ id: string }>) => {
        await delay(SIMULATED_UPSERT_RTT_MS);
        return { upserted: vectors.length };
      }),
    } as unknown as Parameters<typeof indexAllRepos>[2];

    let afterTotalMs = -1;
    const afterPromise = indexAllRepos(repos, embeddingClient, vectorService, {
      batchSize: BATCH_SIZE,
      indexMode: 'readme',
      readmeBatchFetcher,
      readmeFetcher: (owner, repo, signal) => githubApi.getRepositoryReadme(owner, repo, signal),
    }).then((res) => {
      afterTotalMs = Date.now() - afterStart;
      return res;
    });
    await vi.runAllTimersAsync();
    const result = await afterPromise;

    expect(result.indexed).toBe(REPO_COUNT);
    expect(result.errors).toBe(0);

    // Request counts: 1,000 REST -> 32 GraphQL + 0 REST (>96% reduction)
    expect(baselineRestRequests).toBe(1000);
    expect(afterGraphqlRequests).toBe(Math.ceil(REPO_COUNT / BATCH_SIZE));
    expect(afterGraphqlRequests).toBeLessThanOrEqual(32);
    expect(afterRestRequests).toBe(0);

    // Time to first embedding batch: 200 barriers * 25ms = 5,000ms -> 1 GraphQL call = 25ms
    expect(baselineFirstEmbedAtMs).toBe((REPO_COUNT / 5) * SIMULATED_GITHUB_RTT_MS);
    expect(afterFirstEmbedAtMs).toBe(SIMULATED_GITHUB_RTT_MS);
    expect(afterFirstEmbedAtMs).toBeLessThan(baselineFirstEmbedAtMs);

    // Total duration drops substantially
    expect(afterTotalMs).toBeLessThan(baselineTotalMs);

    // Peak retained README bytes: 1,000 * 16KB = 16MB -> 32 * 16KB = 512KB
    expect(baselinePeakReadmeBytes).toBe(REPO_COUNT * sampleReadme.length);
    expect(afterPeakReadmeBytes).toBe(BATCH_SIZE * sampleReadme.length);
    expect(afterPeakReadmeBytes).toBeLessThan(baselinePeakReadmeBytes);
  });
});

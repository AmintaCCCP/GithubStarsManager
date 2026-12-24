import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Repository } from '../../types';
import { defaultCategories } from '../schema';
import { createRepositorySlice } from './repositorySlice';
import { GitHubListsApiService } from '../../services/githubListsApi';

vi.mock('../../services/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), errorFromError: vi.fn() },
}));

const LATENCY_MS = Number(process.env.PUSH_BENCH_LATENCY_MS ?? 2);
const IS_BASELINE_RUN = process.env.PUSH_BENCH_BASELINE === '1';

function makeRepo(index: number, topics: string[] = ['cli']): Repository {
  const name = `repo-${index}`;
  return {
    id: index + 1,
    name,
    full_name: `owner/${name}`,
    description: null,
    html_url: `https://github.com/owner/${name}`,
    stargazers_count: 1,
    forks_count: 0,
    forks: 0,
    language: null,
    created_at: '2024-01-01T00:00:00Z',
    updated_at: '2024-01-01T00:00:00Z',
    pushed_at: '2024-01-01T00:00:00Z',
    owner: { login: 'owner', avatar_url: '' },
    topics,
  };
}

interface ScenarioMetrics {
  scenario: string;
  resolveHttpCalls: number;
  mutationHttpCalls: number;
  peakResolveConcurrency: number;
  peakMutationConcurrency: number;
  peakTotalConcurrency: number;
  elapsedMs: number;
}

async function runScenario(options: {
  scenario: string;
  repoCount: number;
  remoteListItemsCount: number;
  latencyMs: number;
}): Promise<ScenarioMetrics> {
  const { scenario, repoCount, remoteListItemsCount, latencyMs } = options;
  const repositories = Array.from({ length: repoCount }, (_, i) => makeRepo(i));
  const remoteItems = repositories.slice(0, remoteListItemsCount).map((r) => r.full_name);

  let resolveHttpCalls = 0;
  let mutationHttpCalls = 0;
  let inFlightResolve = 0;
  let inFlightMutation = 0;
  let inFlightTotal = 0;
  let peakResolveConcurrency = 0;
  let peakMutationConcurrency = 0;
  let peakTotalConcurrency = 0;

  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  vi.mocked(window.fetch).mockImplementation(async (_input, init) => {
    const parsed = JSON.parse(String(init?.body ?? '{}')) as {
      query: string;
      variables?: Record<string, unknown>;
    };
    const query = parsed.query ?? '';
    const variables = parsed.variables ?? {};

    const isResolve = query.includes('repository(owner:');
    const isMutation = query.includes('updateUserListsForItem');

    inFlightTotal++;
    peakTotalConcurrency = Math.max(peakTotalConcurrency, inFlightTotal);
    if (isResolve) {
      resolveHttpCalls++;
      inFlightResolve++;
      peakResolveConcurrency = Math.max(peakResolveConcurrency, inFlightResolve);
    } else if (isMutation) {
      mutationHttpCalls++;
      inFlightMutation++;
      peakMutationConcurrency = Math.max(peakMutationConcurrency, inFlightMutation);
    }

    try {
      if (isResolve || isMutation) {
        await sleep(latencyMs);
      }

      let data: unknown;
      if (query.includes('user(login:')) {
        data = {
          user: {
            lists: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                { id: 'L_devtools', name: 'Development Tools', description: null, isPrivate: true },
              ],
            },
          },
        };
      } else if (query.includes('node(id: $listId)')) {
        const cursorIndex = variables.itemCursor ? Number(variables.itemCursor) : 0;
        const page = remoteItems.slice(cursorIndex, cursorIndex + 100);
        const nextIndex = cursorIndex + page.length;
        const hasNextPage = nextIndex < remoteItems.length;
        data = {
          node: {
            items: {
              pageInfo: { hasNextPage, endCursor: hasNextPage ? String(nextIndex) : null },
              nodes: page.map((fullName, idx) => ({
                __typename: 'Repository',
                id: `R_${cursorIndex + idx}`,
                nameWithOwner: fullName,
              })),
            },
          },
        };
      } else if (isResolve) {
        const responseData: Record<string, { id: string; nameWithOwner: string }> = {};
        for (const varName of Object.keys(variables)) {
          if (varName.endsWith('Owner')) {
            const alias = varName.slice(0, -'Owner'.length);
            const owner = String(variables[varName]);
            const name = String(variables[`${alias}Name`]);
            responseData[alias] = {
              id: `NODE_${owner}_${name}`,
              nameWithOwner: `${owner}/${name}`,
            };
          }
        }
        data = responseData;
      } else if (isMutation) {
        data = { updateUserListsForItem: { clientMutationId: 'ok' } };
      } else {
        throw new Error(`Unexpected GraphQL query in benchmark: ${query}`);
      }

      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        json: async () => ({ data }),
        headers: { get: () => null },
      } as unknown as Response;
    } finally {
      inFlightTotal--;
      if (isResolve) inFlightResolve--;
      if (isMutation) inFlightMutation--;
    }
  });

  const state: Record<string, unknown> = {
    listsPush: {
      isRunning: false,
      total: 0,
      done: 0,
      currentLabel: null,
      message: null,
      error: null,
    },
    githubToken: 'token',
    user: { login: 'octocat' },
    repositories,
    customCategories: [],
    language: 'en',
    hiddenDefaultCategoryIds: defaultCategories.filter((c) => c.id !== 'devtools').map((c) => c.id),
    defaultCategoryOverrides: {},
    categoryListIdMap: { devtools: 'L_devtools' },
  };
  const set = (partial: unknown) => {
    const next =
      typeof partial === 'function'
        ? (partial as (s: Record<string, unknown>) => Record<string, unknown>)(state)
        : partial;
    Object.assign(state, next);
  };
  const get = () => state;

  const slice = createRepositorySlice(set as never, get as never);
  const api = new GitHubListsApiService('gh_token');

  const start = performance.now();
  await slice.pushCategoriesToLists(api);
  const elapsedMs = Math.round(performance.now() - start);

  expect((state.listsPush as { error: string | null }).error).toBeNull();
  expect((state.listsPush as { isRunning: boolean }).isRunning).toBe(false);

  return {
    scenario,
    resolveHttpCalls,
    mutationHttpCalls,
    peakResolveConcurrency,
    peakMutationConcurrency,
    peakTotalConcurrency,
    elapsedMs,
  };
}

describe('pushCategoriesToLists deterministic benchmark', () => {
  afterEach(() => {
    vi.mocked(window.fetch).mockReset();
  });

  it('measures no-op (2500/0), small edit (2500/1), and full push (1000/1000)', async () => {
    const noOp = await runScenario({
      scenario: 'no-op (2500 repos, 0 changes)',
      repoCount: 2500,
      remoteListItemsCount: 2500,
      latencyMs: LATENCY_MS,
    });

    const smallEdit = await runScenario({
      scenario: 'small edit (2500 repos, 1 change)',
      repoCount: 2500,
      remoteListItemsCount: 2499,
      latencyMs: LATENCY_MS,
    });

    const fullPush = await runScenario({
      scenario: 'full push (1000 repos, 1000 changes)',
      repoCount: 1000,
      remoteListItemsCount: 0,
      latencyMs: LATENCY_MS,
    });

    console.log(
      `[PUSH_BENCH latency=${LATENCY_MS}ms]\n` +
        JSON.stringify([noOp, smallEdit, fullPush], null, 2),
    );

    if (!IS_BASELINE_RUN) {
      expect(noOp.resolveHttpCalls).toBe(0);
      expect(noOp.mutationHttpCalls).toBe(0);

      expect(smallEdit.resolveHttpCalls).toBe(1);
      expect(smallEdit.mutationHttpCalls).toBe(1);

      expect(fullPush.resolveHttpCalls).toBe(20);
      expect(fullPush.mutationHttpCalls).toBe(1000);
      expect(fullPush.peakResolveConcurrency).toBeGreaterThan(1);
      expect(fullPush.peakResolveConcurrency).toBeLessThanOrEqual(3);
      expect(fullPush.peakMutationConcurrency).toBeGreaterThan(1);
      expect(fullPush.peakMutationConcurrency).toBeLessThanOrEqual(3);
    }
  }, 120_000);
});

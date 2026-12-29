import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ForkTimeline } from './ForkTimeline';
import { useAppStore } from '../store/useAppStore';
import { GitHubApiService } from '../services/githubApi';
import type { ForkRepo } from '../types';

vi.mock('../store/useAppStore', () => ({
  useAppStore: vi.fn(),
}));

const toastMock = vi.fn();
const confirmMock = vi.fn();

vi.mock('../hooks/useDialog', () => ({
  useDialog: () => ({
    toast: toastMock,
    confirm: confirmMock,
  }),
}));

const createRestListFork = (id: number, owner: string, name: string): ForkRepo => ({
  id,
  name,
  fork: true,
  full_name: `${owner}/${name}`,
  description: `${name} description`,
  html_url: `https://github.com/${owner}/${name}`,
  stargazers_count: 1,
  forks_count: 1,
  forks: 1,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  pushed_at: '2026-01-03T00:00:00.000Z',
  default_branch: 'main',
  owner: {
    login: owner,
    avatar_url: `https://github.com/${owner}.png`,
  },
  // GitHub's /user/repos?type=forks endpoint omits both `parent` and `source`
  source: undefined as unknown as ForkRepo['source'],
});

const mockUseAppStore = vi.mocked(useAppStore);

describe('ForkTimeline 100-fork refresh benchmark', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('measures peak in-flight REST requests, total REST calls, setState count, and wall-clock time for 100 forks', async () => {
    const forkCount = 100;
    const forksPayload = Array.from({ length: forkCount }, (_, index) =>
      createRestListFork(index + 1, 'tamina', `fork-${index + 1}`),
    );

    const storeState = {
      user: {
        id: 1,
        login: 'tamina',
        name: 'Tamina',
        avatar_url: 'https://github.com/tamina.png',
        email: null,
      },
      forks: [] as ForkRepo[],
      readForks: new Set<number>(),
      githubToken: 'token',
      language: 'en' as const,
      markForkAsRead: vi.fn(),
      forkSearchQuery: '',
      forkIsRefreshing: false,
      setForkSearchQuery: vi.fn(),
      setForkIsRefreshing: vi.fn((refreshing: boolean) => {
        storeState.forkIsRefreshing = refreshing;
      }),
      setUser: vi.fn(),
    };

    const setStateSpy = vi.fn((updater: unknown) => {
      if (typeof updater === 'function') {
        Object.assign(
          storeState,
          (updater as (state: typeof storeState) => Partial<typeof storeState>)(storeState),
        );
      } else if (updater && typeof updater === 'object') {
        Object.assign(storeState, updater);
      }
    });

    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);
    Object.assign(mockUseAppStore, {
      getState: vi.fn(() => storeState),
      setState: setStateSpy,
    });

    let inFlight = 0;
    let peakInFlight = 0;
    let restCallCount = 0;
    let repoDetailCalls = 0;
    let compareCalls = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      );
      const pathname = url.pathname;

      if (pathname === '/user/orgs') {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (pathname === '/user/repos') {
        const page = Number(url.searchParams.get('page') || '1');
        const body = page === 1 ? forksPayload : [];
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (pathname === '/graphql') {
        return new Response(
          JSON.stringify({
            data: {
              viewer: {
                pullRequests: {
                  nodes: [],
                  pageInfo: { hasNextPage: false, endCursor: null },
                },
              },
            },
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }

      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      restCallCount += 1;
      try {
        // Small async delay to simulate network latency and expose concurrency spikes
        await new Promise((resolve) => setTimeout(resolve, 2));
        if (pathname.includes('/compare/')) {
          compareCalls += 1;
          return new Response(JSON.stringify({ behind_by: compareCalls % 2 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        repoDetailCalls += 1;
        const repoName = pathname.split('/').pop() || 'fork';
        return new Response(
          JSON.stringify({
            parent: {
              owner: { login: 'upstream' },
              full_name: `upstream/${repoName}`,
              html_url: `https://github.com/upstream/${repoName}`,
            },
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      } finally {
        inFlight -= 1;
      }
    }) as typeof fetch;

    // Ensure real GitHubApiService is used
    expect(GitHubApiService).toBeDefined();

    const { rerender } = render(<ForkTimeline />);
    await screen.findByRole('button', { name: 'Refresh' });

    // First refresh (cold cache: no parent metadata yet)
    const firstStart = performance.now();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(
      () => {
        expect(toastMock).toHaveBeenCalledTimes(1);
      },
      { timeout: 15_000 },
    );
    const firstDurationMs = Math.round((performance.now() - firstStart) * 100) / 100;
    const firstMetrics = {
      peakInFlight,
      restCallCount,
      repoDetailCalls,
      compareCalls,
      setStateCalls: setStateSpy.mock.calls.length,
      durationMs: firstDurationMs,
    };

    // Reset counters for repeat refresh
    inFlight = 0;
    peakInFlight = 0;
    restCallCount = 0;
    repoDetailCalls = 0;
    compareCalls = 0;
    setStateSpy.mockClear();
    rerender(<ForkTimeline />);

    // Repeat refresh (warm cache: parent metadata should be preserved)
    const repeatStart = performance.now();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(
      () => {
        expect(toastMock).toHaveBeenCalledTimes(2);
      },
      { timeout: 15_000 },
    );
    const repeatDurationMs = Math.round((performance.now() - repeatStart) * 100) / 100;
    const repeatMetrics = {
      peakInFlight,
      restCallCount,
      repoDetailCalls,
      compareCalls,
      setStateCalls: setStateSpy.mock.calls.length,
      durationMs: repeatDurationMs,
    };

    console.info(
      '[BENCHMARK_100_FORKS]',
      JSON.stringify({ first: firstMetrics, repeat: repeatMetrics }),
    );
    expect(storeState.forks).toHaveLength(forkCount);
    expect(firstMetrics.peakInFlight).toBeLessThanOrEqual(5);
    expect(firstMetrics.restCallCount).toBe(forkCount * 2);
    expect(firstMetrics.setStateCalls).toBeLessThanOrEqual(Math.ceil(forkCount / 10) + 1);
    expect(repeatMetrics.peakInFlight).toBeLessThanOrEqual(5);
    expect(repeatMetrics.repoDetailCalls).toBe(0);
    expect(repeatMetrics.compareCalls).toBe(forkCount);
    expect(repeatMetrics.restCallCount).toBe(forkCount);
    // 1 initial fork-list merge + 1 final batched syncSnapshot persist
    expect(repeatMetrics.setStateCalls).toBe(2);
  });
});

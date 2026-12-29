import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { GitHubApiService, GitHubRepoDetailRead } from './githubApi';
import type { WeeklySyncStatus } from '../types';
import { logger } from './logger';
import { backend } from './backendAdapter';
import {
  REST_ENRICH_CONCURRENCY,
  REPO_DETAIL_TTL_MS,
  UNAVAILABLE_RETRY_MS,
  RECENT_SYNC_SKIP_MS,
  isAbortError,
  isRateLimitError,
  isUpstreamRateLimitError,
  isTokenInvalidError,
  markPersistenceError,
  isPersistenceError,
  markStalledCursorError,
  isStalledCursorError,
  reposNeedingDetail,
  runWithConcurrency,
  enrichRepos,
  enrichReposViaRest,
  createExclusiveSyncRunner,
  isTimestampWithinWindow,
  isRecentlySynced,
  followsSignatureOf,
  fetchHtmlViaDesktopOrBackend,
  type DiscoveryStoredRepoBase,
} from './discoverySyncShared';

const makeDetail = (fullName: string, stars = 100): GitHubRepoDetailRead =>
  ({
    id: fullName.length,
    name: fullName.split('/')[1],
    full_name: fullName,
    description: `desc of ${fullName}`,
    html_url: `https://github.com/${fullName}`,
    stargazers_count: stars,
    forks_count: 10,
    forks: 10,
    language: 'TypeScript',
    created_at: '2024-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    pushed_at: '2026-01-01T00:00:00Z',
    owner: {
      login: fullName.split('/')[0],
      avatar_url: `https://github.com/${fullName.split('/')[0]}.png`,
    },
    topics: [],
  }) as unknown as GitHubRepoDetailRead;

const makeRepo = (
  fullName: string,
  detail: GitHubRepoDetailRead | null = null,
  lastFetchedAt = '',
): DiscoveryStoredRepoBase => ({
  fullName,
  detail,
  lastFetchedAt,
});

describe('discoverySyncShared', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('error classification and tagging helpers', () => {
    it('classifies abort, rate-limit, and token-invalid errors accurately', () => {
      expect(isAbortError(new DOMException('Aborted', 'AbortError'))).toBe(true);
      expect(isAbortError(Object.assign(new Error('anything'), { name: 'AbortError' }))).toBe(true);
      expect(isAbortError(new Error('Aborted'))).toBe(true);
      expect(isAbortError(new Error('network failed'))).toBe(false);
      expect(isAbortError('Aborted')).toBe(false);

      expect(isRateLimitError(new Error('GitHub API rate limit exceeded. Try again later.'))).toBe(
        true,
      );
      expect(
        isRateLimitError(
          Object.assign(new Error('GitHub API error: 429 Too Many Requests'), { status: 429 }),
        ),
      ).toBe(true);
      expect(
        isRateLimitError(
          Object.assign(new Error('GitHub API error: 403 Forbidden'), {
            status: 403,
            githubMessage: 'You have exceeded a secondary rate limit.',
          }),
        ),
      ).toBe(true);
      expect(isRateLimitError(new Error('rate limit'))).toBe(false);
      expect(
        isUpstreamRateLimitError(Object.assign(new Error('request failed'), { status: 429 })),
      ).toBe(true);
      expect(isUpstreamRateLimitError(new Error('t.me responded 429'))).toBe(true);

      expect(isTokenInvalidError(new Error('GitHub token expired or invalid'))).toBe(true);
      expect(isTokenInvalidError(new Error('invalid'))).toBe(false);
    });

    it('tags persistence and stalled-cursor errors without mutating non-Errors', () => {
      const persistErr = new Error('tx failed');
      expect(isPersistenceError(persistErr)).toBe(false);
      expect(markPersistenceError(persistErr)).toBe(persistErr);
      expect(isPersistenceError(persistErr)).toBe(true);
      expect(isPersistenceError('tx failed')).toBe(false);
      expect(markPersistenceError('non-error')).toBe('non-error');

      const cursorErr = new Error('stalled');
      expect(isStalledCursorError(cursorErr)).toBe(false);
      expect(markStalledCursorError(cursorErr)).toBe(cursorErr);
      expect(isStalledCursorError(cursorErr)).toBe(true);
      expect(isStalledCursorError(null)).toBe(false);
    });
  });

  describe('reposNeedingDetail', () => {
    it('selects unfetched, stale (>30d), and retryable unavailable (>7d) repos while skipping fresh ones', () => {
      const now = Date.parse('2026-06-01T00:00:00Z');
      const repos = new Map<string, DiscoveryStoredRepoBase>([
        ['a/new', makeRepo('a/new', null, '')],
        [
          'a/fresh',
          makeRepo(
            'a/fresh',
            makeDetail('a/fresh'),
            new Date(now - REPO_DETAIL_TTL_MS + 1000).toISOString(),
          ),
        ],
        [
          'a/stale',
          makeRepo(
            'a/stale',
            makeDetail('a/stale'),
            new Date(now - REPO_DETAIL_TTL_MS - 1000).toISOString(),
          ),
        ],
        [
          'a/dead-recent',
          makeRepo(
            'a/dead-recent',
            null,
            new Date(now - UNAVAILABLE_RETRY_MS + 1000).toISOString(),
          ),
        ],
        [
          'a/dead-retry',
          makeRepo('a/dead-retry', null, new Date(now - UNAVAILABLE_RETRY_MS - 1000).toISOString()),
        ],
      ]);

      const targets = reposNeedingDetail(
        repos,
        new Set(['a/new', 'a/fresh', 'a/stale', 'a/dead-recent', 'a/dead-retry', 'a/missing']),
        now,
      );

      expect(targets.map((r) => r.fullName)).toEqual(['a/new', 'a/stale', 'a/dead-retry']);
    });
  });

  describe('enrichRepos and enrichReposViaRest', () => {
    it('writes null on GraphQL null by default (preserveDetailOnNull: false)', async () => {
      const existing = makeDetail('foo/gone', 50);
      const repo = makeRepo('foo/gone', existing, '2025-01-01T00:00:00Z');
      const api = {
        graphqlFetchRepositories: vi.fn(
          async () => new Map<string, GitHubRepoDetailRead | null>([['foo/gone', null]]),
        ),
        getRepositoryDetails: vi.fn(),
      } as unknown as GitHubApiService;
      const statuses: Array<WeeklySyncStatus | null> = [];

      await enrichRepos(api, [repo], (s) => statuses.push(s), {
        loggerCategory: 'telegram',
      });

      expect(repo.detail).toBeNull();
      expect(repo.lastFetchedAt).not.toBe('2025-01-01T00:00:00Z');
      expect(api.getRepositoryDetails).not.toHaveBeenCalled();
      expect(statuses[0]).toEqual({ phase: 'enriching', current: 0, total: 1 });
    });

    it('preserves existing detail on GraphQL null and tracks changedRepoKeys when preserveDetailOnNull is true', async () => {
      const existing = makeDetail('Foo/Kept', 99);
      const kept = makeRepo('Foo/Kept', existing, '2025-01-01T00:00:00Z');
      const updated = makeRepo('Bar/Fresh', null, '');
      const freshDetail = makeDetail('Bar/Fresh', 200);
      const changedRepoKeys = new Set<string>();

      const api = {
        graphqlFetchRepositories: vi.fn(
          async (_fullNames: string[], opts?: { onBatchDone?: (n: number) => void }) => {
            opts?.onBatchDone?.(1);
            return new Map<string, GitHubRepoDetailRead | null>([
              ['foo/kept', null],
              ['bar/fresh', freshDetail],
            ]);
          },
        ),
        getRepositoryDetails: vi.fn(),
      } as unknown as GitHubApiService;

      await enrichRepos(api, [kept, updated], undefined, {
        loggerCategory: 'weeklyIssues',
        changedRepoKeys,
        preserveDetailOnNull: true,
      });

      expect(kept.detail).toBe(existing);
      expect(updated.detail).toBe(freshDetail);
      expect(changedRepoKeys).toEqual(new Set(['foo/kept', 'bar/fresh']));
      expect(api.getRepositoryDetails).not.toHaveBeenCalled();
    });

    it('falls back to REST for repos omitted from GraphQL or when GraphQL fails, recording changedRepoKeys and logging with category', async () => {
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      const r1 = makeRepo('Owner/One');
      const r2 = makeRepo('Owner/Missing');
      const detail1 = makeDetail('Owner/One', 42);
      const changedRepoKeys = new Set<string>();

      const api = {
        graphqlFetchRepositories: vi.fn(async () => {
          throw new Error('GraphQL 502 Bad Gateway');
        }),
        getRepositoryDetails: vi.fn(async (owner: string, name: string) => {
          if (owner === 'owner' && name === 'one') return detail1;
          throw new Error('404 Not Found');
        }),
      } as unknown as GitHubApiService;

      const statuses: Array<WeeklySyncStatus | null> = [];
      await enrichRepos(api, [r1, r2], (s) => statuses.push(s), {
        loggerCategory: 'xTweet',
        changedRepoKeys,
      });

      expect(r1.detail).toBe(detail1);
      expect(r1.lastFetchedAt).not.toBe('');
      expect(r2.detail).toBeNull();
      expect(r2.lastFetchedAt).not.toBe('');
      expect(changedRepoKeys).toEqual(new Set(['owner/one', 'owner/missing']));
      expect(warnSpy).toHaveBeenCalledWith(
        'xTweet',
        'GraphQL batch enrichment failed, falling back to REST',
        expect.any(Error),
      );
      expect(warnSpy).toHaveBeenCalledWith(
        'xTweet',
        'Repo details unavailable: Owner/Missing',
        expect.any(Error),
      );
      expect(statuses).toContainEqual({ phase: 'enriching', current: 1, total: 2 });
      expect(statuses).toContainEqual({ phase: 'enriching', current: 2, total: 2 });
    });

    it('rethrows abort, rate-limit, and token-invalid errors without falling back to REST', async () => {
      for (const fatal of [
        new DOMException('Aborted', 'AbortError'),
        new Error('GitHub API rate limit exceeded'),
        new Error('GitHub token expired or invalid'),
      ]) {
        const api = {
          graphqlFetchRepositories: vi.fn(async () => {
            throw fatal;
          }),
          getRepositoryDetails: vi.fn(),
        } as unknown as GitHubApiService;

        await expect(
          enrichRepos(api, [makeRepo('a/b')], undefined, { loggerCategory: 'telegram' }),
        ).rejects.toBe(fatal);
        expect(api.getRepositoryDetails).not.toHaveBeenCalled();
      }
    });

    it('aborts enrichReposViaRest immediately when signal is already aborted', async () => {
      const controller = new AbortController();
      controller.abort();
      const api = {
        getRepositoryDetails: vi.fn(),
      } as unknown as GitHubApiService;

      await expect(
        enrichReposViaRest(api, [makeRepo('a/b')], undefined, {
          loggerCategory: 'telegram',
          signal: controller.signal,
        }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(api.getRepositoryDetails).not.toHaveBeenCalled();
    });

    it('runs enrichReposViaRest with bounded concurrency (<= 5), monotonic progress, and fast rate-limit short-circuit', async () => {
      const repos = Array.from({ length: 12 }, (_, i) => makeRepo(`org/repo-${i}`));
      let active = 0;
      let maxActive = 0;
      const api = {
        getRepositoryDetails: vi.fn(async (owner: string, name: string) => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          await new Promise((r) => setTimeout(r, 10));
          active -= 1;
          return makeDetail(`${owner}/${name}`);
        }),
      } as unknown as GitHubApiService;

      const progressCounts: number[] = [];
      await enrichReposViaRest(
        api,
        repos,
        (s) => {
          if (s?.phase === 'enriching') progressCounts.push(s.current);
        },
        { loggerCategory: 'telegram' },
      );

      expect(maxActive).toBe(REST_ENRICH_CONCURRENCY);
      expect(progressCounts).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
      expect(repos.every((r) => r.detail !== null)).toBe(true);

      // Rate-limit short-circuit: stops workers from claiming remaining repos
      const rateLimitRepos = Array.from({ length: 20 }, (_, i) => makeRepo(`org/rl-${i}`));
      const rlApi = {
        getRepositoryDetails: vi.fn(async (_owner: string, name: string) => {
          await new Promise((r) => setTimeout(r, 5));
          if (name === 'rl-0') {
            throw new Error('GitHub API rate limit exceeded');
          }
          return makeDetail(`org/${name}`);
        }),
      } as unknown as GitHubApiService;

      await expect(
        enrichReposViaRest(rlApi, rateLimitRepos, undefined, { loggerCategory: 'xTweet' }),
      ).rejects.toThrow('GitHub API rate limit exceeded');
      // At most initial worker pool (5) requests started before short-circuit stopped claiming new tasks
      expect(
        (rlApi.getRepositoryDetails as ReturnType<typeof vi.fn>).mock.calls.length,
      ).toBeLessThanOrEqual(REST_ENRICH_CONCURRENCY + 1);

      // GitHub 429 (status + "Too Many Requests" text) must short-circuit instead of marking repos unavailable
      const rest429Repos = Array.from({ length: 20 }, (_, i) => makeRepo(`org/rest-${i}`));
      const rest429Api = {
        getRepositoryDetails: vi.fn(async () => {
          await new Promise((r) => setTimeout(r, 5));
          throw Object.assign(new Error('GitHub API error: 429 Too Many Requests'), {
            status: 429,
          });
        }),
      } as unknown as GitHubApiService;

      await expect(
        enrichReposViaRest(rest429Api, rest429Repos, undefined, { loggerCategory: 'telegram' }),
      ).rejects.toThrow('429');
      expect(
        (rest429Api.getRepositoryDetails as ReturnType<typeof vi.fn>).mock.calls.length,
      ).toBeLessThanOrEqual(REST_ENRICH_CONCURRENCY + 1);
    });

    it('runWithConcurrency rejects an already-aborted signal even when there are no items', async () => {
      const controller = new AbortController();
      controller.abort();
      await expect(
        runWithConcurrency([], async () => 1, { concurrency: 2, signal: controller.signal }),
      ).rejects.toMatchObject({ name: 'AbortError' });
    });

    it('runWithConcurrency preserves input order and reduces 30-repo REST enrichment latency by >65% vs serial', async () => {
      const ordered = await runWithConcurrency(
        [30, 5, 15, 1],
        async (delay) => {
          await new Promise((r) => setTimeout(r, delay));
          return delay * 2;
        },
        { concurrency: 3 },
      );
      expect(ordered).toEqual([60, 10, 30, 2]);

      const PER_REPO_MS = 15;
      const REPO_COUNT = 30;
      const repos = Array.from({ length: REPO_COUNT }, (_, i) => makeRepo(`bench/repo-${i}`));
      const api = {
        getRepositoryDetails: vi.fn(async (owner: string, name: string) => {
          await new Promise((r) => setTimeout(r, PER_REPO_MS));
          return makeDetail(`${owner}/${name}`);
        }),
      } as unknown as GitHubApiService;

      const start = performance.now();
      await enrichReposViaRest(api, repos, undefined, { loggerCategory: 'weeklyIssues' });
      const concurrentMs = performance.now() - start;
      // Serial baseline was REPO_COUNT * (PER_REPO_MS + 80ms fixed sleep) = 2850ms;
      // even without fixed sleep, serial would be REPO_COUNT * PER_REPO_MS = 450ms.
      const serialNoSleepMs = REPO_COUNT * PER_REPO_MS;
      expect(concurrentMs).toBeLessThan(serialNoSleepMs * 0.35);
    });
  });

  describe('createExclusiveSyncRunner', () => {
    it('cancels overlapping runs, skips superseded middle waiters, and clears status only for the final owner', async () => {
      const runner = createExclusiveSyncRunner();
      const events: string[] = [];
      const statuses1: Array<WeeklySyncStatus | null> = [];
      const statuses2: Array<WeeklySyncStatus | null> = [];
      const statuses3: Array<WeeklySyncStatus | null> = [];

      let releaseFirst!: () => void;
      const firstGate = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });

      const run1 = runner.run(
        async (signal) => {
          events.push('run1:start');
          await firstGate;
          events.push(`run1:end:aborted=${signal.aborted}`);
        },
        (s) => statuses1.push(s),
      );

      // Both run2 and run3 arrive while run1 is still settling.
      const run2 = runner.run(
        async () => {
          events.push('run2:start');
        },
        (s) => statuses2.push(s),
      );

      const run3 = runner.run(
        async (signal) => {
          events.push(`run3:start:aborted=${signal.aborted}`);
        },
        (s) => statuses3.push(s),
      );

      releaseFirst();
      await Promise.all([run1, run2, run3]);

      expect(events).toEqual(['run1:start', 'run1:end:aborted=true', 'run3:start:aborted=false']);
      expect(statuses1).toEqual([]);
      expect(statuses2).toEqual([]);
      expect(statuses3).toEqual([null]);
    });

    it('abort() signals the active run and waits for it to finish', async () => {
      const runner = createExclusiveSyncRunner();
      let finished = false;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let sawAbort = false;

      const runPromise = runner.run(async (signal) => {
        signal.addEventListener('abort', () => {
          sawAbort = true;
        });
        await gate;
        finished = true;
      });

      const abortPromise = runner.abort();
      expect(sawAbort).toBe(true);
      expect(finished).toBe(false);
      release();
      await Promise.all([runPromise, abortPromise]);
      expect(finished).toBe(true);
    });

    it('isolates runner instances so channels never block each other', async () => {
      const runnerA = createExclusiveSyncRunner();
      const runnerB = createExclusiveSyncRunner();
      let releaseA!: () => void;
      const gateA = new Promise<void>((resolve) => {
        releaseA = resolve;
      });
      let bCompletedWhileARunning = false;

      const runA = runnerA.run(async () => {
        await gateA;
      });

      await runnerB.run(async () => {
        bCompletedWhileARunning = true;
      });

      expect(bCompletedWhileARunning).toBe(true);
      releaseA();
      await runA;
    });
  });

  describe('watermark and signature helpers', () => {
    it('evaluates timestamp-only recency window', () => {
      const now = Date.parse('2026-06-01T12:00:00Z');
      expect(isTimestampWithinWindow(null, RECENT_SYNC_SKIP_MS, now)).toBe(false);
      expect(isTimestampWithinWindow('not-a-date', RECENT_SYNC_SKIP_MS, now)).toBe(false);
      expect(
        isTimestampWithinWindow(
          new Date(now - RECENT_SYNC_SKIP_MS + 1).toISOString(),
          RECENT_SYNC_SKIP_MS,
          now,
        ),
      ).toBe(true);
      expect(
        isTimestampWithinWindow(
          new Date(now - RECENT_SYNC_SKIP_MS).toISOString(),
          RECENT_SYNC_SKIP_MS,
          now,
        ),
      ).toBe(false);
    });

    it('evaluates signature-checked recency and normalizes follow signatures', () => {
      const now = Date.parse('2026-06-01T12:00:00Z');
      const sig = followsSignatureOf(['Beta', 'alpha', 'ALPHA', 'gamma']);
      expect(sig).toBe('alpha,beta,gamma');

      const recentTs = new Date(now - 5_000).toISOString();
      expect(
        isRecentlySynced(
          { lastSyncedAt: recentTs, followsSignature: sig },
          sig,
          RECENT_SYNC_SKIP_MS,
          now,
        ),
      ).toBe(true);
      expect(
        isRecentlySynced(
          { lastSyncedAt: recentTs, followsSignature: 'alpha' },
          sig,
          RECENT_SYNC_SKIP_MS,
          now,
        ),
      ).toBe(false);
      expect(
        isRecentlySynced(
          { lastSyncedAt: null, followsSignature: sig },
          sig,
          RECENT_SYNC_SKIP_MS,
          now,
        ),
      ).toBe(false);
    });
  });

  describe('fetchHtmlViaDesktopOrBackend', () => {
    it('returns HTML from desktop IPC when available without calling fetch', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      const html = await fetchHtmlViaDesktopOrBackend({
        canUseDesktop: () => true,
        fetchViaDesktop: async () => '<html>desktop</html>',
        backendPath: '/test/path',
        backendFailedMessage: (status) => `backend failed (${status})`,
        unsupportedModeMessage: 'unsupported',
      });

      expect(html).toBe('<html>desktop</html>');
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('falls back to backend when desktop IPC throws and returns validated HTML', async () => {
      vi.spyOn(backend, 'backendUrl', 'get').mockReturnValue('http://localhost:3001/api');
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ html: '<html>backend</html>' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const html = await fetchHtmlViaDesktopOrBackend({
        canUseDesktop: () => true,
        fetchViaDesktop: async () => {
          throw new Error('desktop IPC failed');
        },
        backendPath: '/telegram/channel/demo',
        backendFailedMessage: (status) => `backend failed (${status})`,
        unsupportedModeMessage: 'unsupported',
      });

      expect(html).toBe('<html>backend</html>');
      expect(fetchSpy).toHaveBeenCalledWith(
        'http://localhost:3001/api/telegram/channel/demo',
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });

    it('throws backend status error on non-OK response and invalid payload error when html is missing', async () => {
      vi.spyOn(backend, 'backendUrl', 'get').mockReturnValue('http://localhost:3001/api');
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('err', { status: 502 }));

      await expect(
        fetchHtmlViaDesktopOrBackend({
          canUseDesktop: () => false,
          fetchViaDesktop: async () => null,
          backendPath: '/xtweet/profile/demo',
          backendFailedMessage: (status) => `backend failed (${status})`,
          unsupportedModeMessage: 'unsupported',
        }),
      ).rejects.toThrow('backend failed (502)');

      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 't.me responded 429', code: 'UPSTREAM_ERROR' }), {
          status: 502,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      const rateLimitError = await fetchHtmlViaDesktopOrBackend({
        canUseDesktop: () => false,
        fetchViaDesktop: async () => null,
        backendPath: '/telegram/channel/demo',
        backendFailedMessage: (status) => `backend failed (${status})`,
        unsupportedModeMessage: 'unsupported',
      }).catch((error: unknown) => error);
      expect(rateLimitError).toBeInstanceOf(Error);
      expect((rateLimitError as Error).message).toBe('backend failed (502): t.me responded 429');
      expect(isUpstreamRateLimitError(rateLimitError)).toBe(true);

      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ html: 123 }), { status: 200 }),
      );

      await expect(
        fetchHtmlViaDesktopOrBackend({
          canUseDesktop: () => false,
          fetchViaDesktop: async () => null,
          backendPath: '/xtweet/profile/demo',
          backendFailedMessage: (status) => `backend failed (${status})`,
          unsupportedModeMessage: 'unsupported',
        }),
      ).rejects.toThrow('服务端返回数据无效');
    });

    it('rethrows desktopError when backend is unavailable, otherwise throws unsupportedModeMessage', async () => {
      vi.spyOn(backend, 'backendUrl', 'get').mockReturnValue('');
      const desktopErr = new Error('electron ipc timeout');

      await expect(
        fetchHtmlViaDesktopOrBackend({
          canUseDesktop: () => true,
          fetchViaDesktop: async () => {
            throw desktopErr;
          },
          backendPath: '/test',
          backendFailedMessage: (status) => `failed (${status})`,
          unsupportedModeMessage: 'unsupported mode',
        }),
      ).rejects.toBe(desktopErr);

      await expect(
        fetchHtmlViaDesktopOrBackend({
          canUseDesktop: () => false,
          fetchViaDesktop: async () => null,
          backendPath: '/test',
          backendFailedMessage: (status) => `failed (${status})`,
          unsupportedModeMessage: 'unsupported mode',
        }),
      ).rejects.toThrow('unsupported mode');
    });
  });
});

import { describe, expect, it, vi } from 'vitest';
import type { Repository } from '../types';
import {
  buildIssuesEvidence,
  hydrateIssueHitComments,
  type IssueComment,
  type IssueCommentsReader,
  type IssueHitWithComments,
  type IssueSearchHit,
} from './repositoryChatMetaSources';

const makeHit = (number: number, comments: number): IssueSearchHit => ({
  number,
  title: `Issue #${number}`,
  state: 'open',
  html_url: `https://github.com/owner/repo/issues/${number}`,
  body: `Body for issue #${number}`,
  comments,
  updated_at: '2026-06-01T00:00:00.000Z',
  labels: ['bug'],
});

const makeComment = (user: string, body: string): IssueComment => ({
  user,
  createdAt: '2026-06-02T00:00:00.000Z',
  body,
});

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

const createDeferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const repository: Repository = {
  id: 1,
  name: 'repo',
  full_name: 'owner/repo',
  description: 'Test repo',
  html_url: 'https://github.com/owner/repo',
  stargazers_count: 1,
  forks_count: 0,
  forks: 0,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-06-01T00:00:00.000Z',
  pushed_at: '2026-06-01T00:00:00.000Z',
  owner: { login: 'owner', avatar_url: 'https://example.com/avatar.png' },
  topics: [],
};

describe('hydrateIssueHitComments', () => {
  it('starts all 3 eligible comment fetches concurrently before any single call resolves', async () => {
    const deferreds = new Map<number, Deferred<IssueComment[]>>([
      [101, createDeferred<IssueComment[]>()],
      [102, createDeferred<IssueComment[]>()],
      [103, createDeferred<IssueComment[]>()],
    ]);
    const startedIssues: number[] = [];
    const github: IssueCommentsReader = {
      getRepositoryIssueComments: vi.fn((_owner, _repo, issueNumber) => {
        startedIssues.push(issueNumber);
        return deferreds.get(issueNumber)!.promise;
      }),
    };
    const controller = new AbortController();
    const hits = [makeHit(101, 2), makeHit(102, 5), makeHit(103, 1)];

    const resultPromise = hydrateIssueHitComments(github, 'owner', 'repo', hits, controller.signal);

    expect(startedIssues).toEqual([101, 102, 103]);
    expect(github.getRepositoryIssueComments).toHaveBeenCalledTimes(3);
    for (const issueNumber of [101, 102, 103]) {
      expect(github.getRepositoryIssueComments).toHaveBeenCalledWith('owner', 'repo', issueNumber, {
        perPage: 6,
        signal: controller.signal,
      });
    }

    deferreds.get(101)!.resolve([makeComment('alice', 'Fix for 101')]);
    deferreds.get(102)!.resolve([makeComment('bob', 'Fix for 102')]);
    deferreds.get(103)!.resolve([makeComment('carol', 'Fix for 103')]);

    const hydrated = await resultPromise;
    expect(hydrated.map((item) => item.number)).toEqual([101, 102, 103]);
    expect(hydrated.map((item) => item.commentThreads)).toEqual([
      [makeComment('alice', 'Fix for 101')],
      [makeComment('bob', 'Fix for 102')],
      [makeComment('carol', 'Fix for 103')],
    ]);
  });

  it('preserves deterministic input order when comment requests resolve out of order', async () => {
    const deferreds = new Map<number, Deferred<IssueComment[]>>([
      [10, createDeferred<IssueComment[]>()],
      [20, createDeferred<IssueComment[]>()],
      [30, createDeferred<IssueComment[]>()],
    ]);
    const github: IssueCommentsReader = {
      getRepositoryIssueComments: vi.fn(
        (_owner, _repo, issueNumber) => deferreds.get(issueNumber)!.promise,
      ),
    };
    const controller = new AbortController();
    const hits = [makeHit(10, 3), makeHit(20, 4), makeHit(30, 1)];

    const resultPromise = hydrateIssueHitComments(github, 'owner', 'repo', hits, controller.signal);

    // Resolve in reverse / out-of-order sequence: #30 -> #10 -> #20
    deferreds.get(30)!.resolve([makeComment('user-30', 'Comment 30')]);
    await Promise.resolve();
    deferreds.get(10)!.resolve([makeComment('user-10', 'Comment 10')]);
    await Promise.resolve();
    deferreds.get(20)!.resolve([makeComment('user-20', 'Comment 20')]);

    const hydrated = await resultPromise;
    expect(hydrated.map((item) => item.number)).toEqual([10, 20, 30]);
    expect(hydrated[0].commentThreads).toEqual([makeComment('user-10', 'Comment 10')]);
    expect(hydrated[1].commentThreads).toEqual([makeComment('user-20', 'Comment 20')]);
    expect(hydrated[2].commentThreads).toEqual([makeComment('user-30', 'Comment 30')]);
  });

  it('fetches only hits matching index < 3 && hit.comments > 0 and attaches empty commentThreads to others', async () => {
    const github: IssueCommentsReader = {
      getRepositoryIssueComments: vi.fn(async (_owner, _repo, issueNumber) => [
        makeComment('dev', `Comment on #${issueNumber}`),
      ]),
    };
    const controller = new AbortController();
    const hits = [
      makeHit(1, 2), // index 0, comments > 0 -> eligible
      makeHit(2, 0), // index 1, comments === 0 -> skipped
      makeHit(3, 4), // index 2, comments > 0 -> eligible
      makeHit(4, 9), // index 3, index >= 3 -> skipped
      makeHit(5, 1), // index 4, index >= 3 -> skipped
    ];

    const hydrated = await hydrateIssueHitComments(
      github,
      'owner',
      'repo',
      hits,
      controller.signal,
    );

    expect(github.getRepositoryIssueComments).toHaveBeenCalledTimes(2);
    expect(github.getRepositoryIssueComments).toHaveBeenNthCalledWith(1, 'owner', 'repo', 1, {
      perPage: 6,
      signal: controller.signal,
    });
    expect(github.getRepositoryIssueComments).toHaveBeenNthCalledWith(2, 'owner', 'repo', 3, {
      perPage: 6,
      signal: controller.signal,
    });
    expect(hydrated.map((item) => item.number)).toEqual([1, 2, 3, 4, 5]);
    expect(hydrated[0].commentThreads).toEqual([makeComment('dev', 'Comment on #1')]);
    expect(hydrated[1].commentThreads).toEqual([]);
    expect(hydrated[2].commentThreads).toEqual([makeComment('dev', 'Comment on #3')]);
    expect(hydrated[3].commentThreads).toEqual([]);
    expect(hydrated[4].commentThreads).toEqual([]);
  });

  it('falls back to [] on a non-abort rejection for one issue while preserving comments on remaining issues', async () => {
    const github: IssueCommentsReader = {
      getRepositoryIssueComments: vi.fn(async (_owner, _repo, issueNumber) => {
        if (issueNumber === 202) {
          throw new Error('GitHub API 502 Bad Gateway');
        }
        return [makeComment('maintainer', `Workaround for #${issueNumber}`)];
      }),
    };
    const controller = new AbortController();
    const hits = [makeHit(201, 2), makeHit(202, 3), makeHit(203, 1)];

    const hydrated = await hydrateIssueHitComments(
      github,
      'owner',
      'repo',
      hits,
      controller.signal,
    );

    expect(hydrated.map((item) => item.number)).toEqual([201, 202, 203]);
    expect(hydrated[0].commentThreads).toEqual([makeComment('maintainer', 'Workaround for #201')]);
    expect(hydrated[1].commentThreads).toEqual([]);
    expect(hydrated[2].commentThreads).toEqual([makeComment('maintainer', 'Workaround for #203')]);
  });

  it('rethrows the abort error when the AbortSignal aborts during in-flight comment requests', async () => {
    const controller = new AbortController();
    const abortError = new DOMException('Repository tool call timed out.', 'TimeoutError');
    const github: IssueCommentsReader = {
      getRepositoryIssueComments: vi.fn(
        (_owner, _repo, _issueNumber, options) =>
          new Promise<IssueComment[]>((_resolve, reject) => {
            options?.signal?.addEventListener(
              'abort',
              () => {
                reject(options.signal?.reason ?? abortError);
              },
              { once: true },
            );
          }),
      ),
    };
    const hits = [makeHit(301, 2), makeHit(302, 3), makeHit(303, 4)];

    const resultPromise = hydrateIssueHitComments(github, 'owner', 'repo', hits, controller.signal);
    controller.abort(abortError);

    await expect(resultPromise).rejects.toBe(abortError);
  });

  it('rethrows immediately when the AbortSignal is already aborted before fetching', async () => {
    const controller = new AbortController();
    const abortError = new DOMException('User cancelled request.', 'AbortError');
    controller.abort(abortError);
    const github: IssueCommentsReader = {
      getRepositoryIssueComments: vi.fn(),
    };
    const hits = [makeHit(401, 2), makeHit(402, 3)];

    await expect(
      hydrateIssueHitComments(github, 'owner', 'repo', hits, controller.signal),
    ).rejects.toBe(abortError);
    expect(github.getRepositoryIssueComments).not.toHaveBeenCalled();
  });

  it('reduces wall-clock latency by ~3x compared to sequential hydration while preserving evidence parity', async () => {
    const simulatedDelayMs = 60;
    const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const github: IssueCommentsReader = {
      getRepositoryIssueComments: vi.fn(async (_owner, _repo, issueNumber) => {
        await delay(simulatedDelayMs);
        return [makeComment(`author-${issueNumber}`, `Resolution in #${issueNumber}`)];
      }),
    };
    const hits = [makeHit(501, 2), makeHit(502, 4), makeHit(503, 3), makeHit(504, 5)];
    const controller = new AbortController();

    // Baseline: original sequential loop
    const sequentialStart = performance.now();
    const sequentialResult: IssueHitWithComments[] = [];
    for (const [index, hit] of hits.entries()) {
      let comments: IssueComment[] = [];
      if (index < 3 && hit.comments > 0) {
        comments = await github.getRepositoryIssueComments('owner', 'repo', hit.number, {
          perPage: 6,
          signal: controller.signal,
        });
      }
      sequentialResult.push({ ...hit, commentThreads: comments });
    }
    const sequentialElapsedMs = performance.now() - sequentialStart;

    // Optimized: shared parallel helper
    const parallelStart = performance.now();
    const parallelResult = await hydrateIssueHitComments(
      github,
      'owner',
      'repo',
      hits,
      controller.signal,
    );
    const parallelElapsedMs = performance.now() - parallelStart;

    expect(parallelResult).toEqual(sequentialResult);
    const sequentialEvidence = buildIssuesEvidence(repository, sequentialResult).map((e) => ({
      path: e.path,
      url: e.url,
      contentHash: e.contentHash,
      excerpt: e.excerpt,
    }));
    const parallelEvidence = buildIssuesEvidence(repository, parallelResult).map((e) => ({
      path: e.path,
      url: e.url,
      contentHash: e.contentHash,
      excerpt: e.excerpt,
    }));
    expect(parallelEvidence).toEqual(sequentialEvidence);
    // 3 serial round trips (~180ms) vs 1 parallel round trip (~60ms): at least 2x faster
    expect(sequentialElapsedMs).toBeGreaterThanOrEqual(simulatedDelayMs * 2.5);
    expect(parallelElapsedMs).toBeLessThan(sequentialElapsedMs / 2);
  });
});

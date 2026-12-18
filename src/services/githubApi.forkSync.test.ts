import { afterEach, describe, expect, it, vi } from 'vitest';
import { GitHubApiService } from './githubApi';

describe('GitHubApiService.checkForkSyncNeeded', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('issues 2 REST calls without parentFullName and only 1 compare call when parentFullName is provided', async () => {
    const requestedPaths: string[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      requestedPaths.push(url.pathname);

      if (url.pathname === '/repos/tamina/demo-fork') {
        return new Response(JSON.stringify({
          parent: {
            owner: { login: 'upstream' },
            full_name: 'upstream/demo-fork',
            html_url: 'https://github.com/upstream/demo-fork',
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.pathname === '/repos/tamina/demo-fork/compare/upstream:main...tamina:main') {
        return new Response(JSON.stringify({ behind_by: 3 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const api = new GitHubApiService('test-token');

    const firstResult = await api.checkForkSyncNeeded('tamina', 'demo-fork', 'main');
    expect(firstResult).toEqual({
      needsSync: true,
      parentFullName: 'upstream/demo-fork',
      parentHtmlUrl: 'https://github.com/upstream/demo-fork',
    });
    expect(requestedPaths).toEqual([
      '/repos/tamina/demo-fork',
      '/repos/tamina/demo-fork/compare/upstream:main...tamina:main',
    ]);

    requestedPaths.length = 0;

    const repeatResult = await api.checkForkSyncNeeded('tamina', 'demo-fork', 'main', 'upstream/demo-fork');
    expect(repeatResult).toEqual({
      needsSync: true,
      parentFullName: 'upstream/demo-fork',
      parentHtmlUrl: undefined,
    });
    expect(requestedPaths).toEqual([
      '/repos/tamina/demo-fork/compare/upstream:main...tamina:main',
    ]);
  });

  it('short-circuits immediately when passed an already-aborted AbortSignal', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as typeof fetch;

    const controller = new AbortController();
    controller.abort();

    const api = new GitHubApiService('test-token');
    const result = await api.checkForkSyncNeeded('tamina', 'demo-fork', 'main', 'upstream/demo-fork', controller.signal);

    expect(result).toEqual({ needsSync: undefined });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('forwards AbortSignal to fetch and returns needsSync: undefined when aborted mid-flight', async () => {
    const controller = new AbortController();

    globalThis.fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (signal?.aborted) {
        reject(new DOMException('The operation was aborted.', 'AbortError'));
        return;
      }
      signal?.addEventListener('abort', () => {
        reject(new DOMException('The operation was aborted.', 'AbortError'));
      });
    })) as typeof fetch;

    const api = new GitHubApiService('test-token');
    const promise = api.checkForkSyncNeeded('tamina', 'demo-fork', 'main', 'upstream/demo-fork', controller.signal);

    controller.abort();
    const result = await promise;

    expect(result).toEqual({ needsSync: undefined });
  });
});

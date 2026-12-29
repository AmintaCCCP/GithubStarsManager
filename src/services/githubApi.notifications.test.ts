import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitHubNotificationThread } from '../types';
import {
  GitHubApiService,
  GitHubTokenPermissionError,
  MIN_NOTIFICATION_POLL_INTERVAL_SECONDS,
  hasNotificationsScope,
  parseOAuthScopes,
  resolveNotificationPollIntervalSeconds,
  toNotificationHtmlUrl,
} from './githubApi';

function makeThread(subjectUrl: string | null): GitHubNotificationThread {
  return {
    id: '1',
    unread: true,
    reason: 'mention',
    updated_at: '2026-12-28T10:00:00Z',
    last_read_at: null,
    url: 'https://api.github.com/notifications/threads/1',
    subject: {
      title: 'Test thread',
      url: subjectUrl,
      latest_comment_url: null,
      type: 'PullRequest',
    },
    repository: {
      id: 1,
      name: 'next.js',
      full_name: 'vercel/next.js',
      html_url: 'https://github.com/vercel/next.js',
      owner: { login: 'vercel', avatar_url: '' },
      private: false,
    },
  };
}

describe('githubApi notifications & following radar endpoints', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('parses X-OAuth-Scopes and checks notifications/repo permission', () => {
    expect(parseOAuthScopes(null)).toBeNull();
    expect(parseOAuthScopes('read:user, notifications, gist')).toEqual([
      'read:user',
      'notifications',
      'gist',
    ]);
    expect(hasNotificationsScope(['notifications'])).toBe(true);
    expect(hasNotificationsScope(['repo'])).toBe(true);
    expect(hasNotificationsScope(['public_repo', 'read:user'])).toBe(false);
    expect(hasNotificationsScope(null)).toBeNull();
  });

  it('enforces minimum 60s X-Poll-Interval floor', () => {
    expect(resolveNotificationPollIntervalSeconds(null)).toBe(
      MIN_NOTIFICATION_POLL_INTERVAL_SECONDS,
    );
    expect(resolveNotificationPollIntervalSeconds(15)).toBe(60);
    expect(resolveNotificationPollIntervalSeconds(60)).toBe(60);
    expect(resolveNotificationPollIntervalSeconds(180)).toBe(180);
  });

  it('maps GitHub API subject URLs to human-readable web URLs', () => {
    expect(
      toNotificationHtmlUrl(makeThread('https://api.github.com/repos/vercel/next.js/pulls/42001')),
    ).toBe('https://github.com/vercel/next.js/pull/42001');

    expect(
      toNotificationHtmlUrl(makeThread('https://api.github.com/repos/vercel/next.js/issues/99')),
    ).toBe('https://github.com/vercel/next.js/issues/99');

    expect(
      toNotificationHtmlUrl(
        makeThread('https://api.github.com/repos/vercel/next.js/commits/abc123'),
      ),
    ).toBe('https://github.com/vercel/next.js/commit/abc123');

    expect(
      toNotificationHtmlUrl(makeThread('https://api.github.com/repos/vercel/next.js/releases/777')),
    ).toBe('https://github.com/vercel/next.js/releases');

    expect(toNotificationHtmlUrl(makeThread(null))).toBe('https://github.com/vercel/next.js');
  });

  it('sends If-Modified-Since and returns notModified on 304', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(null, {
        status: 304,
        headers: {
          'Last-Modified': 'Mon, 28 Dec 2026 10:00:00 GMT',
          'X-Poll-Interval': '120',
          'X-OAuth-Scopes': 'notifications, read:user',
          'X-RateLimit-Remaining': '4990',
        },
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const api = new GitHubApiService('ghp_test_token');
    const result = await api.getNotifications({
      all: false,
      ifModifiedSince: 'Mon, 28 Dec 2026 09:50:00 GMT',
    });

    expect(result.notModified).toBe(true);
    expect(result.notifications).toEqual([]);
    expect(result.lastModified).toBe('Mon, 28 Dec 2026 10:00:00 GMT');
    expect(result.pollIntervalSeconds).toBe(120);
    expect(result.hasNotificationsScope).toBe(true);

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/notifications?all=false&per_page=50');
    const headers = init?.headers as Record<string, string>;
    expect(headers['If-Modified-Since']).toBe('Mon, 28 Dec 2026 09:50:00 GMT');
  });

  it('throws GitHubTokenPermissionError on 403 notifications response', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ message: 'Resource not accessible by personal access token' }),
        {
          status: 403,
          headers: {
            'Content-Type': 'application/json',
            'X-OAuth-Scopes': 'read:user',
          },
        },
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const api = new GitHubApiService('ghp_limited_token');
    await expect(api.getNotifications({ all: false })).rejects.toBeInstanceOf(
      GitHubTokenPermissionError,
    );
  });

  it('handles 205/204 empty responses for mark read, mark done, and mark all read', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 205 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 205 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const api = new GitHubApiService('ghp_test_token');
    await expect(api.markNotificationThreadRead('12345')).resolves.toBeUndefined();
    await expect(api.markNotificationThreadDone('12345')).resolves.toBeUndefined();
    await expect(api.markAllNotificationsRead('2026-12-28T10:00:00Z')).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[0][1]?.method).toBe('PATCH');
    expect(String(fetchMock.mock.calls[0][0])).toContain('/notifications/threads/12345');
    expect(fetchMock.mock.calls[1][1]?.method).toBe('DELETE');
    expect(fetchMock.mock.calls[2][1]?.method).toBe('PUT');
  });

  it('fetches following users and starred repos with star+json Accept header', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              id: 1,
              login: 'gaearon',
              avatar_url: 'https://avatars/1',
              html_url: 'https://github.com/gaearon',
            },
          ]),
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'X-RateLimit-Remaining': '4950',
            },
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              starred_at: '2026-12-27T12:00:00Z',
              repo: {
                id: 500,
                name: 'vite',
                full_name: 'vitejs/vite',
                description: 'Next generation frontend tooling',
                html_url: 'https://github.com/vitejs/vite',
                stargazers_count: 72000,
                language: 'TypeScript',
                created_at: '2020-04-21T00:00:00Z',
                updated_at: '2026-12-27T12:00:00Z',
                pushed_at: '2026-12-27T11:00:00Z',
                owner: { login: 'vitejs', avatar_url: 'https://avatars/vite' },
                topics: ['vite'],
                forks_count: 6500,
                open_issues_count: 300,
                default_branch: 'main',
              },
            },
          ]),
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'X-RateLimit-Remaining': '4949',
            },
          },
        ),
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const api = new GitHubApiService('ghp_test_token');
    const following = await api.getUserFollowing({ perPage: 100, maxPages: 1 });
    expect(following).toHaveLength(1);
    expect(following[0].login).toBe('gaearon');

    const starred = await api.getUserStarredWithTimestamps('gaearon', { page: 1, perPage: 30 });
    expect(starred.items).toHaveLength(1);
    expect(starred.items[0].starred_at).toBe('2026-12-27T12:00:00Z');
    expect(starred.items[0].repo.full_name).toBe('vitejs/vite');
    const starredHeaders = fetchMock.mock.calls[1][1]?.headers as Record<string, string>;
    expect(starredHeaders['Accept']).toBe('application/vnd.github.star+json');
  });
});

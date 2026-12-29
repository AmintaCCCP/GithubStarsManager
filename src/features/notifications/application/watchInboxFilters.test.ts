import { describe, expect, it } from 'vitest';
import type { GitHubNotificationThread } from '../../../types';
import {
  countUnreadNotifications,
  filterNotifications,
  formatUnreadBadgeCount,
  groupNotificationsByRepo,
  isHighPriorityNotification,
  listNotificationRepos,
  matchesReasonFilter,
} from './watchInboxFilters';

function makeThread(overrides: Partial<GitHubNotificationThread> = {}): GitHubNotificationThread {
  return {
    id: '1',
    unread: true,
    reason: 'mention',
    updated_at: '2026-12-28T10:00:00Z',
    last_read_at: null,
    url: 'https://api.github.com/notifications/threads/1',
    subject: {
      title: 'Fix cache invalidation',
      url: 'https://api.github.com/repos/vercel/next.js/issues/123',
      latest_comment_url: null,
      type: 'Issue',
    },
    repository: {
      id: 101,
      name: 'next.js',
      full_name: 'vercel/next.js',
      html_url: 'https://github.com/vercel/next.js',
      owner: {
        login: 'vercel',
        avatar_url: 'https://avatars.githubusercontent.com/u/14985020',
      },
      private: false,
    },
    ...overrides,
  };
}

describe('watchInboxFilters', () => {
  it('formats unread badge counts with 99+ cap', () => {
    expect(formatUnreadBadgeCount(0)).toBe('');
    expect(formatUnreadBadgeCount(-5)).toBe('');
    expect(formatUnreadBadgeCount(1)).toBe('1');
    expect(formatUnreadBadgeCount(12)).toBe('12');
    expect(formatUnreadBadgeCount(99)).toBe('99');
    expect(formatUnreadBadgeCount(100)).toBe('99+');
    expect(formatUnreadBadgeCount(512)).toBe('99+');
  });

  it('classifies high priority unread notifications correctly', () => {
    expect(isHighPriorityNotification(makeThread({ reason: 'mention', unread: true }))).toBe(true);
    expect(isHighPriorityNotification(makeThread({ reason: 'team_mention', unread: true }))).toBe(
      true,
    );
    expect(
      isHighPriorityNotification(makeThread({ reason: 'review_requested', unread: true })),
    ).toBe(true);
    expect(isHighPriorityNotification(makeThread({ reason: 'assign', unread: true }))).toBe(true);
    expect(isHighPriorityNotification(makeThread({ reason: 'security_alert', unread: true }))).toBe(
      true,
    );
    expect(
      isHighPriorityNotification(makeThread({ reason: 'security_advisory_credit', unread: true })),
    ).toBe(true);
    expect(isHighPriorityNotification(makeThread({ reason: 'mention', unread: false }))).toBe(
      false,
    );
    expect(isHighPriorityNotification(makeThread({ reason: 'subscribed', unread: true }))).toBe(
      false,
    );
    expect(isHighPriorityNotification(makeThread({ reason: 'comment', unread: true }))).toBe(false);
  });

  it('matches reason filters including team_mention and security_advisory_credit', () => {
    expect(matchesReasonFilter(makeThread({ reason: 'team_mention' }), 'mention')).toBe(true);
    expect(
      matchesReasonFilter(makeThread({ reason: 'security_advisory_credit' }), 'security_alert'),
    ).toBe(true);
    expect(
      matchesReasonFilter(makeThread({ reason: 'review_requested' }), 'review_requested'),
    ).toBe(true);
    expect(matchesReasonFilter(makeThread({ reason: 'subscribed' }), 'review_requested')).toBe(
      false,
    );
    expect(matchesReasonFilter(makeThread({ reason: 'subscribed' }), 'all')).toBe(true);
  });

  it('filters notifications by status, reason, and repository', () => {
    const items = [
      makeThread({ id: '1', unread: true, reason: 'mention' }),
      makeThread({ id: '2', unread: false, reason: 'review_requested' }),
      makeThread({
        id: '3',
        unread: true,
        reason: 'security_alert',
        repository: {
          id: 202,
          name: 'react',
          full_name: 'facebook/react',
          html_url: 'https://github.com/facebook/react',
          owner: { login: 'facebook', avatar_url: '' },
          private: false,
        },
      }),
    ];

    expect(
      filterNotifications(items, {
        readFilter: 'unread',
        reasonFilter: 'all',
        repoFilter: null,
      }).map((t) => t.id),
    ).toEqual(['1', '3']);

    expect(
      filterNotifications(items, {
        readFilter: 'all',
        reasonFilter: 'review_requested',
        repoFilter: null,
      }).map((t) => t.id),
    ).toEqual(['2']);

    expect(
      filterNotifications(items, {
        readFilter: 'unread',
        reasonFilter: 'all',
        repoFilter: 'facebook/react',
      }).map((t) => t.id),
    ).toEqual(['3']);
  });

  it('groups notifications by repository sorted by latest updated_at', () => {
    const items = [
      makeThread({ id: 'a', updated_at: '2026-12-28T08:00:00Z', unread: false }),
      makeThread({
        id: 'b',
        updated_at: '2026-12-28T11:00:00Z',
        unread: true,
        repository: {
          id: 202,
          name: 'react',
          full_name: 'facebook/react',
          html_url: 'https://github.com/facebook/react',
          owner: { login: 'facebook', avatar_url: '' },
          private: false,
        },
      }),
      makeThread({ id: 'c', updated_at: '2026-12-28T09:00:00Z', unread: true }),
    ];

    const groups = groupNotificationsByRepo(items);
    expect(groups).toHaveLength(2);
    expect(groups[0].repoFullName).toBe('facebook/react');
    expect(groups[0].unreadCount).toBe(1);
    expect(groups[1].repoFullName).toBe('vercel/next.js');
    expect(groups[1].unreadCount).toBe(1);
    expect(groups[1].threads.map((t) => t.id)).toEqual(['c', 'a']);
  });

  it('counts unread and lists distinct sorted repositories', () => {
    const items = [
      makeThread({ id: '1', unread: true }),
      makeThread({
        id: '2',
        unread: false,
        repository: {
          id: 202,
          name: 'alpha',
          full_name: 'acme/alpha',
          html_url: 'https://github.com/acme/alpha',
          owner: { login: 'acme', avatar_url: '' },
          private: false,
        },
      }),
    ];

    expect(countUnreadNotifications(items)).toBe(1);
    expect(listNotificationRepos(items)).toEqual(['acme/alpha', 'vercel/next.js']);
  });
});

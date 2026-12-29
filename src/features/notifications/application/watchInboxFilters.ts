import type { GitHubNotificationThread } from '../../../types';

export type WatchInboxReadFilter = 'unread' | 'all';

export type WatchInboxReasonFilter =
  'all' | 'mention' | 'review_requested' | 'assign' | 'security_alert' | 'subscribed';

export interface WatchInboxRepoGroup {
  repoFullName: string;
  repoHtmlUrl: string;
  threads: GitHubNotificationThread[];
  unreadCount: number;
}

const HIGH_PRIORITY_REASONS = new Set<string>([
  'mention',
  'team_mention',
  'review_requested',
  'assign',
  'security_alert',
  'security_advisory_credit',
]);

export function formatUnreadBadgeCount(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return '';
  const normalized = Math.trunc(count);
  return normalized > 99 ? '99+' : String(normalized);
}

export function isHighPriorityNotification(thread: GitHubNotificationThread): boolean {
  return Boolean(thread?.unread && HIGH_PRIORITY_REASONS.has(thread.reason));
}

export function matchesReasonFilter(
  thread: GitHubNotificationThread,
  reasonFilter: WatchInboxReasonFilter,
): boolean {
  if (reasonFilter === 'all') return true;
  if (reasonFilter === 'mention') {
    return thread.reason === 'mention' || thread.reason === 'team_mention';
  }
  if (reasonFilter === 'security_alert') {
    return thread.reason === 'security_alert' || thread.reason === 'security_advisory_credit';
  }
  return thread.reason === reasonFilter;
}

export function filterNotifications(
  threads: readonly GitHubNotificationThread[],
  options: {
    readFilter: WatchInboxReadFilter;
    reasonFilter: WatchInboxReasonFilter;
    repoFilter?: string | null;
  },
): GitHubNotificationThread[] {
  const normalizedRepo = options.repoFilter?.trim().toLowerCase() || null;
  return threads.filter((thread) => {
    if (options.readFilter === 'unread' && !thread.unread) return false;
    if (!matchesReasonFilter(thread, options.reasonFilter)) return false;
    if (normalizedRepo && thread.repository?.full_name?.toLowerCase() !== normalizedRepo) {
      return false;
    }
    return true;
  });
}

export function groupNotificationsByRepo(
  threads: readonly GitHubNotificationThread[],
): WatchInboxRepoGroup[] {
  const groups = new Map<string, WatchInboxRepoGroup>();

  for (const thread of threads) {
    const repoFullName = thread.repository?.full_name || 'unknown';
    const key = repoFullName.toLowerCase();
    let group = groups.get(key);
    if (!group) {
      group = {
        repoFullName,
        repoHtmlUrl: thread.repository?.html_url || 'https://github.com/notifications',
        threads: [],
        unreadCount: 0,
      };
      groups.set(key, group);
    }
    group.threads.push(thread);
    if (thread.unread) {
      group.unreadCount += 1;
    }
  }

  return Array.from(groups.values())
    .map((group) => ({
      ...group,
      threads: [...group.threads].sort(
        (a, b) => Date.parse(b.updated_at || '') - Date.parse(a.updated_at || ''),
      ),
    }))
    .sort(
      (a, b) =>
        Date.parse(b.threads[0]?.updated_at || '') - Date.parse(a.threads[0]?.updated_at || ''),
    );
}

export function countUnreadNotifications(threads: readonly GitHubNotificationThread[]): number {
  let count = 0;
  for (const thread of threads) {
    if (thread.unread) count += 1;
  }
  return count;
}

export function listNotificationRepos(threads: readonly GitHubNotificationThread[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const thread of threads) {
    const fullName = thread.repository?.full_name;
    if (!fullName) continue;
    const key = fullName.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(fullName);
  }
  return result.sort((a, b) => a.localeCompare(b));
}

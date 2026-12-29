import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitHubNotificationThread } from '../types';
import { WatchInboxSheet } from './WatchInboxSheet';
import { TooltipProvider } from './ui/tooltip';

const mocks = vi.hoisted(() => ({
  useWatchInbox: vi.fn(),
  setOpen: vi.fn(),
  setReadFilter: vi.fn(),
  setReasonFilter: vi.fn(),
  setRepoFilter: vi.fn(),
  setHighlightedThreadId: vi.fn(),
  refresh: vi.fn(),
  markThreadRead: vi.fn(),
  markThreadDone: vi.fn(),
  markRepoGroupRead: vi.fn(),
  markAllRead: vi.fn(),
}));

vi.mock('../features/notifications/hooks/useWatchInbox', () => ({
  useWatchInbox: () => mocks.useWatchInbox(),
  getNotificationOpenUrl: (thread: GitHubNotificationThread) =>
    thread.repository?.html_url || 'https://github.com/notifications',
}));

function makeThread(overrides: Partial<GitHubNotificationThread> = {}): GitHubNotificationThread {
  return {
    id: '101',
    unread: true,
    reason: 'review_requested',
    updated_at: '2026-12-28T11:30:00Z',
    last_read_at: null,
    url: 'https://api.github.com/notifications/threads/101',
    subject: {
      title: 'feat: add header watch inbox drawer',
      url: 'https://api.github.com/repos/vercel/next.js/pulls/42001',
      latest_comment_url: null,
      type: 'PullRequest',
    },
    repository: {
      id: 1,
      name: 'next.js',
      full_name: 'vercel/next.js',
      html_url: 'https://github.com/vercel/next.js',
      owner: { login: 'vercel', avatar_url: 'https://avatars/vercel' },
      private: false,
    },
    ...overrides,
  };
}

function buildHookState(overrides: Record<string, unknown> = {}) {
  return {
    isOpen: true,
    threads: [
      makeThread({ id: '101', reason: 'review_requested', unread: true }),
      makeThread({
        id: '102',
        reason: 'security_alert',
        unread: true,
        updated_at: '2026-12-28T10:30:00Z',
        subject: {
          title: 'Security vulnerability in dependency',
          url: null,
          latest_comment_url: null,
          type: 'RepositoryVulnerabilityAlert',
        },
        repository: {
          id: 2,
          name: 'react',
          full_name: 'facebook/react',
          html_url: 'https://github.com/facebook/react',
          owner: { login: 'facebook', avatar_url: 'https://avatars/facebook' },
          private: false,
        },
      }),
    ],
    unreadCount: 2,
    isLoading: false,
    isRefreshing: false,
    isMutating: false,
    permissionMissing: false,
    error: null,
    readFilter: 'unread',
    reasonFilter: 'all',
    repoFilter: null,
    highlightedThreadId: null,
    setOpen: mocks.setOpen,
    setReadFilter: mocks.setReadFilter,
    setReasonFilter: mocks.setReasonFilter,
    setRepoFilter: mocks.setRepoFilter,
    setHighlightedThreadId: mocks.setHighlightedThreadId,
    refresh: mocks.refresh,
    markThreadRead: mocks.markThreadRead,
    markThreadDone: mocks.markThreadDone,
    markRepoGroupRead: mocks.markRepoGroupRead,
    markAllRead: mocks.markAllRead,
    ...overrides,
  };
}

describe('WatchInboxSheet', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders grouped notifications and triggers single read, done, group read, and mark all read', () => {
    mocks.useWatchInbox.mockReturnValue(buildHookState());

    render(
      <TooltipProvider>
        <WatchInboxSheet />
      </TooltipProvider>,
    );

    expect(screen.getByText('vercel/next.js')).toBeInTheDocument();
    expect(screen.getByText('facebook/react')).toBeInTheDocument();
    expect(screen.getByText('feat: add header watch inbox drawer')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('watch-inbox-mark-all-read'));
    expect(mocks.markAllRead).toHaveBeenCalledTimes(1);

    const groupReadButtons = screen.getAllByRole('button', { name: '本组已读' });
    fireEvent.click(groupReadButtons[0]);
    expect(mocks.markRepoGroupRead).toHaveBeenCalledWith('vercel/next.js');

    const singleReadButtons = screen.getAllByRole('button', { name: '标为已读' });
    fireEvent.click(singleReadButtons[0]);
    expect(mocks.markThreadRead).toHaveBeenCalledWith('101');

    const singleDoneButtons = screen.getAllByRole('button', { name: '标记完成' });
    fireEvent.click(singleDoneButtons[0]);
    expect(mocks.markThreadDone).toHaveBeenCalledWith('101');
  });

  it('switches status tab and reason filter pills', () => {
    mocks.useWatchInbox.mockReturnValue(buildHookState());

    render(
      <TooltipProvider>
        <WatchInboxSheet />
      </TooltipProvider>,
    );

    fireEvent.click(screen.getByRole('tab', { name: '全部' }));
    expect(mocks.setReadFilter).toHaveBeenCalledWith('all');

    fireEvent.click(screen.getByRole('button', { name: '安全告警' }));
    expect(mocks.setReasonFilter).toHaveBeenCalledWith('security_alert');
  });

  it('shows degraded permission guidance card when notifications scope is missing', () => {
    mocks.useWatchInbox.mockReturnValue(
      buildHookState({
        threads: [],
        unreadCount: 0,
        permissionMissing: true,
      }),
    );

    render(
      <TooltipProvider>
        <WatchInboxSheet />
      </TooltipProvider>,
    );

    expect(screen.getByTestId('watch-inbox-permission-guide')).toBeInTheDocument();
  });
});

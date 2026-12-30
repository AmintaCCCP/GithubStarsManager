import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
  clearError: vi.fn(),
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
    clearError: mocks.clearError,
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

  it('switches status tab and reason filter pills', async () => {
    const user = userEvent.setup();
    mocks.useWatchInbox.mockReturnValue(buildHookState());

    render(
      <TooltipProvider>
        <WatchInboxSheet />
      </TooltipProvider>,
    );

    await user.click(screen.getByRole('tab', { name: '全部' }));
    expect(mocks.setReadFilter).toHaveBeenCalledWith('all');

    await user.click(screen.getByRole('button', { name: '安全告警' }));
    expect(mocks.setReasonFilter).toHaveBeenCalledWith('security_alert');
  });

  it('focuses active filter tab on open instead of refresh button, closes on first Escape, and links tabpanel with arrow-key navigation', async () => {
    const user = userEvent.setup();
    mocks.useWatchInbox.mockReturnValue(buildHookState());

    render(
      <TooltipProvider>
        <WatchInboxSheet />
      </TooltipProvider>,
    );

    const unreadTab = screen.getByRole('tab', { name: '未读' });
    const allTab = screen.getByRole('tab', { name: '全部' });
    const refreshBtn = screen.getByRole('button', { name: '刷新通知' });

    expect(unreadTab).toHaveFocus();
    expect(refreshBtn).not.toHaveFocus();
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    // Tabpanel linkage via aria-controls and aria-labelledby
    const tabpanel = screen.getByRole('tabpanel');
    expect(unreadTab).toHaveAttribute('aria-controls', tabpanel.id);
    expect(tabpanel).toHaveAttribute('aria-labelledby', unreadTab.id);

    // ArrowRight switches tab
    await user.keyboard('{ArrowRight}');
    expect(allTab).toHaveFocus();
    expect(mocks.setReadFilter).toHaveBeenCalledWith('all');

    // First Escape closes the sheet directly
    await user.keyboard('{Escape}');
    expect(mocks.setOpen).toHaveBeenCalledWith(false);
  });

  it('uses opaque sunken surface for read threads and announces permission/error/loading states via LiveStatusRegion', () => {
    mocks.useWatchInbox.mockReturnValue(
      buildHookState({
        readFilter: 'all',
        threads: [makeThread({ id: '201', unread: false })],
        unreadCount: 0,
      }),
    );

    const { rerender } = render(
      <TooltipProvider>
        <WatchInboxSheet />
      </TooltipProvider>,
    );

    const readRow = document.querySelector<HTMLElement>('[data-thread-id="201"]')!;
    expect(readRow.className).toContain('bg-sunken');
    expect(readRow.className).not.toContain('opacity-70');

    // Assertive announcement on permission missing
    mocks.useWatchInbox.mockReturnValue(
      buildHookState({
        threads: [],
        unreadCount: 0,
        permissionMissing: true,
      }),
    );
    rerender(
      <TooltipProvider>
        <WatchInboxSheet />
      </TooltipProvider>,
    );
    const assertiveRegion = document.querySelector<HTMLElement>('[aria-live="assertive"]')!;
    expect(assertiveRegion.textContent).toContain('notifications');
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

  it('shows non-blocking inline error banner with retry & dismiss and announces assertively when threads are non-empty', async () => {
    const user = userEvent.setup();
    mocks.useWatchInbox.mockReturnValue(
      buildHookState({
        error: 'Network timeout while marking read',
      }),
    );

    render(
      <TooltipProvider>
        <WatchInboxSheet />
      </TooltipProvider>,
    );

    // Existing list remains visible
    expect(screen.getByText('vercel/next.js')).toBeInTheDocument();

    // Inline error banner is rendered with retry and dismiss controls
    const banner = screen.getByTestId('watch-inbox-inline-error');
    expect(banner).toHaveTextContent('Network timeout while marking read');

    // Assertive live region announces the error even when list is non-empty
    const assertiveRegion = document.querySelector<HTMLElement>('[aria-live="assertive"]')!;
    expect(assertiveRegion.textContent).toContain('Network timeout while marking read');

    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(mocks.refresh).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: '关闭提示' }));
    expect(mocks.clearError).toHaveBeenCalledTimes(1);
  });

  it('keeps repo selector visible when repoFilter is active and auto-clears stale repoFilter', () => {
    mocks.useWatchInbox.mockReturnValue(
      buildHookState({
        threads: [makeThread({ id: '101' })], // only 1 repo: vercel/next.js
        repoFilter: 'facebook/react', // stale repo no longer in threads
      }),
    );

    render(
      <TooltipProvider>
        <WatchInboxSheet />
      </TooltipProvider>,
    );

    // Repo selector stays visible rather than collapsing to static text
    expect(screen.getByRole('combobox', { name: '按仓库筛选' })).toBeInTheDocument();
    // Stale repoFilter is automatically reset to null
    expect(mocks.setRepoFilter).toHaveBeenCalledWith(null);
  });

  it('distinguishes filtered-empty state and provides one-click reset filters button', async () => {
    const user = userEvent.setup();
    mocks.useWatchInbox.mockReturnValue(
      buildHookState({
        threads: [makeThread({ id: '101', reason: 'review_requested', unread: true })],
        reasonFilter: 'assign',
      }),
    );

    render(
      <TooltipProvider>
        <WatchInboxSheet />
      </TooltipProvider>,
    );

    expect(screen.getByText('当前筛选条件下暂无通知')).toBeInTheDocument();
    const resetBtn = screen.getByTestId('watch-inbox-reset-filters');
    await user.click(resetBtn);

    expect(mocks.setReasonFilter).toHaveBeenCalledWith('all');
    expect(mocks.setRepoFilter).toHaveBeenCalledWith(null);
  });
});

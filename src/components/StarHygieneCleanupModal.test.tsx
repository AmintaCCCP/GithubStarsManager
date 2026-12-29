import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { StarAnalyticsOverviewSheet, StarHygieneCleanupModal } from './StarHygieneCleanupModal';
import { TooltipProvider } from './ui/tooltip';
import { DialogProvider } from '../hooks/useDialog';
import type { Category, Repository } from '../types';
import type { StarHygieneCandidate } from '../features/repositories/application/starAnalytics';

function makeRepo(overrides: Partial<Repository> = {}): Repository {
  return {
    id: 1,
    name: 'demo',
    full_name: 'owner/demo',
    description: 'Demo repo',
    html_url: 'https://github.com/owner/demo',
    stargazers_count: 50,
    forks_count: 0,
    forks: 0,
    language: 'TypeScript',
    created_at: '2024-01-01T00:00:00Z',
    updated_at: '2025-01-01T00:00:00Z',
    pushed_at: '2022-01-01T00:00:00Z',
    starred_at: '2025-01-10T00:00:00Z',
    owner: { login: 'owner', avatar_url: '' },
    topics: ['tooling'],
    license: 'MIT',
    ...overrides,
  };
}

const categories: Category[] = [
  { id: 'all', name: 'All', icon: 'folder', keywords: [] },
  { id: 'dev', name: 'DevTools', icon: 'code', keywords: [] },
];

describe('StarAnalyticsOverviewSheet', () => {
  it('renders profile metrics, triggers click-to-filter, and switches to hygiene tab', () => {
    const onOpenChange = vi.fn();
    const onFilterByLanguage = vi.fn();
    const onOpenCleanupModal = vi.fn();
    const onExportTombstones = vi.fn();

    const repos: Repository[] = [
      makeRepo({ id: 1, full_name: 'org/active', language: 'TypeScript', archived: true }),
      makeRepo({
        id: 2,
        full_name: 'org/vanished',
        star_status: 'missing_remote',
        custom_notes: 'Saved note',
      }),
    ];

    render(
      <StarAnalyticsOverviewSheet
        isOpen
        onOpenChange={onOpenChange}
        repositories={repos}
        allCategories={categories}
        onFilterByLanguage={onFilterByLanguage}
        onFilterByLicense={vi.fn()}
        onFilterByCategory={vi.fn()}
        onFilterUnanalyzed={vi.fn()}
        onOpenCleanupModal={onOpenCleanupModal}
        onExportTombstones={onExportTombstones}
        onDeleteTombstone={vi.fn()}
      />,
    );

    // Click TypeScript bar to filter
    fireEvent.click(screen.getByText('TypeScript'));
    expect(onFilterByLanguage).toHaveBeenCalledWith('TypeScript');
    expect(onOpenChange).toHaveBeenCalledWith(false);

    // Switch to Missing & Hygiene tab
    const tabs = screen.getAllByRole('button', { pressed: false });
    const hygieneTab = tabs.find((btn) => btn.getAttribute('aria-pressed') === 'false');
    expect(hygieneTab).toBeTruthy();
    fireEvent.click(hygieneTab!);

    expect(screen.getByText('org/vanished')).toBeInTheDocument();
    expect(screen.getByText('org/active')).toBeInTheDocument();
  });
});

describe('StarHygieneCleanupModal', () => {
  it('starts cleanup with preserveLocalNotes=true by default and renders summary phase', () => {
    const onStartCleanup = vi.fn();
    const candidates: StarHygieneCandidate[] = [
      {
        repo: makeRepo({ id: 10, full_name: 'org/old', archived: true }),
        reason: 'archived',
        monthsSincePush: 30,
        hasLocalAssets: true,
        preselected: true,
      },
    ];

    const { rerender } = render(
      <StarHygieneCleanupModal
        isOpen
        onClose={vi.fn()}
        candidates={candidates}
        runState={{
          isRunning: false,
          preserveLocalNotes: true,
          completedCount: 0,
          totalCount: 0,
          items: [],
        }}
        onStartCleanup={onStartCleanup}
        onCancelCleanup={vi.fn()}
      />,
    );

    const startBtn = screen.getByRole('button', { name: /\(1\)/ });
    fireEvent.click(startBtn);
    expect(onStartCleanup).toHaveBeenCalledWith([10], true);

    rerender(
      <StarHygieneCleanupModal
        isOpen
        onClose={vi.fn()}
        candidates={candidates}
        runState={{
          isRunning: false,
          preserveLocalNotes: true,
          completedCount: 1,
          totalCount: 1,
          items: [
            {
              repoId: 10,
              fullName: 'org/old',
              status: 'success',
              preservedLocally: true,
            },
          ],
        }}
        onStartCleanup={onStartCleanup}
        onCancelCleanup={vi.fn()}
      />,
    );

    expect(screen.getByText('org/old')).toBeInTheDocument();
  });

  it('requires danger confirmation with local asset info and supports Markdown backup before deleting a tombstone', async () => {
    const onDeleteTombstone = vi.fn();
    const onExportTombstones = vi.fn();
    const tombRepo = makeRepo({
      id: 42,
      full_name: 'org/protected-note-repo',
      star_status: 'missing_remote',
      custom_notes: 'Important migration notes',
      ai_summary: 'AI generated summary',
    });

    render(
      <DialogProvider>
        <StarAnalyticsOverviewSheet
          isOpen
          onOpenChange={vi.fn()}
          repositories={[tombRepo]}
          allCategories={categories}
          onFilterByLanguage={vi.fn()}
          onFilterByLicense={vi.fn()}
          onFilterByCategory={vi.fn()}
          onFilterUnanalyzed={vi.fn()}
          onOpenCleanupModal={vi.fn()}
          onExportTombstones={onExportTombstones}
          onDeleteTombstone={onDeleteTombstone}
        />
      </DialogProvider>,
    );

    const tabs = screen.getAllByRole('button', { pressed: false });
    const hygieneTab = tabs.find((btn) => btn.getAttribute('aria-pressed') === 'false');
    fireEvent.click(hygieneTab!);

    expect(screen.getByTestId('tombstone-action-divider')).toBeInTheDocument();

    // First click opens danger confirmation dialog — must NOT delete immediately
    const deleteBtn = screen.getByRole('button', {
      name: /永久删除此归档记录|Permanently delete/i,
    });
    fireEvent.click(deleteBtn);
    expect(onDeleteTombstone).not.toHaveBeenCalled();

    // Confirmation dialog mentions repo name and local assets
    expect(
      screen.getByText(/org\/protected-note-repo.*(本地笔记|local notes)/i),
    ).toBeInTheDocument();

    // Click "Export Markdown first" extra action — exports without deleting
    fireEvent.click(screen.getByRole('button', { name: /先导出 Markdown|Export Markdown first/i }));
    await waitFor(() => {
      expect(onExportTombstones).toHaveBeenCalledWith([tombRepo]);
    });
    expect(onDeleteTombstone).not.toHaveBeenCalled();

    // Open again and confirm permanent deletion
    fireEvent.click(deleteBtn);
    fireEvent.click(screen.getByRole('button', { name: /确认永久删除|Delete permanently/i }));
    await waitFor(() => {
      expect(onDeleteTombstone).toHaveBeenCalledWith(42);
    });
  });

  it('paginates >40 hygiene candidates with shown/total indicator and Load more button', () => {
    const manyArchived: Repository[] = Array.from({ length: 55 }, (_, i) =>
      makeRepo({
        id: i + 1,
        full_name: `org/archived-${i + 1}`,
        archived: true,
      }),
    );

    render(
      <StarAnalyticsOverviewSheet
        isOpen
        onOpenChange={vi.fn()}
        repositories={manyArchived}
        allCategories={categories}
        onFilterByLanguage={vi.fn()}
        onFilterByLicense={vi.fn()}
        onFilterByCategory={vi.fn()}
        onFilterUnanalyzed={vi.fn()}
        onOpenCleanupModal={vi.fn()}
        onExportTombstones={vi.fn()}
        onDeleteTombstone={vi.fn()}
      />,
    );

    const tabs = screen.getAllByRole('button', { pressed: false });
    const hygieneTab = tabs.find((btn) => btn.getAttribute('aria-pressed') === 'false');
    fireEvent.click(hygieneTab!);

    expect(screen.getByTestId('hygiene-shown-count')).toHaveTextContent(/40.*55/);
    const loadMoreBtn = screen.getByRole('button', { name: /加载更多|Load more/i });
    fireEvent.click(loadMoreBtn);

    expect(screen.getByTestId('hygiene-shown-count')).toHaveTextContent(/55.*55/);
    expect(screen.queryByRole('button', { name: /加载更多|Load more/i })).not.toBeInTheDocument();
  });

  it('blocks cleanup with banner when githubToken is missing, heals stale initialSelectedIds, and locks at 100 batch limit', () => {
    const candidates: StarHygieneCandidate[] = Array.from({ length: 102 }, (_, idx) => ({
      repo: makeRepo({ id: idx + 1, full_name: `org/cand-${idx + 1}`, archived: true }),
      reason: 'archived',
      monthsSincePush: 30,
      hasLocalAssets: false,
      preselected: true,
    }));

    const onStartCleanup = vi.fn();
    render(
      <StarHygieneCleanupModal
        isOpen
        onClose={vi.fn()}
        candidates={candidates}
        initialSelectedIds={[99999]}
        hasGithubToken={false}
        runState={{
          isRunning: false,
          preserveLocalNotes: true,
          completedCount: 0,
          totalCount: 0,
          items: [],
        }}
        onStartCleanup={onStartCleanup}
        onCancelCleanup={vi.fn()}
      />,
    );

    // Missing token banner is visible and Start button is disabled
    expect(screen.getByTestId('hygiene-missing-token-banner')).toBeInTheDocument();
    const startBtn = screen.getByRole('button', { name: /\(100\)/ });
    expect(startBtn).toBeDisabled();

    // Stale initialSelectedIds=[99999] fell back to preselected candidates (100 capped), triggering batch limit lock
    expect(screen.getByTestId('hygiene-batch-limit-banner')).toBeInTheDocument();
    const unchecked101 = screen.getByRole('checkbox', { name: 'org/cand-101' });
    expect(unchecked101).toBeDisabled();
  });

  it('requires danger confirmation when preserveLocalNotes is unchecked before permanent cleanup', async () => {
    const onStartCleanup = vi.fn();
    const candidates: StarHygieneCandidate[] = [
      {
        repo: makeRepo({ id: 7, full_name: 'org/perm-delete', archived: true }),
        reason: 'archived',
        monthsSincePush: 36,
        hasLocalAssets: true,
        preselected: true,
      },
    ];

    render(
      <DialogProvider>
        <StarHygieneCleanupModal
          isOpen
          onClose={vi.fn()}
          candidates={candidates}
          hasGithubToken
          runState={{
            isRunning: false,
            preserveLocalNotes: true,
            completedCount: 0,
            totalCount: 0,
            items: [],
          }}
          onStartCleanup={onStartCleanup}
          onCancelCleanup={vi.fn()}
        />
      </DialogProvider>,
    );

    // Uncheck "preserve local notes" checkbox (first checkbox in preview)
    const checkboxes = screen.getAllByRole('checkbox');
    fireEvent.click(checkboxes[0]);

    // Click Start cleanup -> should open danger confirm dialog instead of calling onStartCleanup immediately
    const startBtn = screen.getByRole('button', { name: /\(1\)/ });
    fireEvent.click(startBtn);
    expect(onStartCleanup).not.toHaveBeenCalled();

    // Confirm permanent cleanup
    fireEvent.click(screen.getByRole('button', { name: /确认永久清理|Clean up permanently/i }));
    await waitFor(() => {
      expect(onStartCleanup).toHaveBeenCalledWith([7], false);
    });
  });

  it('triggers Explore Active Forks and Find Similar quick actions in Hygiene list without toggling checkbox', () => {
    const onExploreForks = vi.fn();
    const onFindSimilar = vi.fn();
    const longName =
      'super-long-organization-name/very-long-archived-repository-name-for-layout-testing';
    const longRepo = makeRepo({
      id: 99,
      full_name: longName,
      archived: true,
      pushed_at: '2021-01-01T00:00:00Z',
    });

    render(
      <TooltipProvider>
        <StarAnalyticsOverviewSheet
          isOpen
          initialTab="hygiene"
          onOpenChange={vi.fn()}
          repositories={[longRepo]}
          allCategories={categories}
          onFilterByLanguage={vi.fn()}
          onFilterByLicense={vi.fn()}
          onFilterByCategory={vi.fn()}
          onFilterUnanalyzed={vi.fn()}
          onOpenCleanupModal={vi.fn()}
          onExportTombstones={vi.fn()}
          onDeleteTombstone={vi.fn()}
          onExploreForks={onExploreForks}
          onFindSimilar={onFindSimilar}
        />
      </TooltipProvider>,
    );

    const checkbox = screen.getByRole('checkbox', { name: longName });
    expect(checkbox).not.toBeChecked();

    const nameEl = screen.getByText(longName);
    expect(nameEl).toHaveAttribute('title', longName);
    expect(nameEl).toHaveClass('truncate');

    fireEvent.click(screen.getByTestId('hygiene-explore-forks-99'));
    expect(onExploreForks).toHaveBeenCalledTimes(1);
    expect(onExploreForks).toHaveBeenCalledWith(longRepo);
    expect(checkbox).not.toBeChecked();

    fireEvent.click(screen.getByTestId('hygiene-find-similar-99'));
    expect(onFindSimilar).toHaveBeenCalledTimes(1);
    expect(onFindSimilar).toHaveBeenCalledWith(longRepo);
    expect(checkbox).not.toBeChecked();
  });
});

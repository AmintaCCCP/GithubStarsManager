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

  it('renders repo descriptions with graceful empty-state fallback and View on GitHub link without toggling checkbox', () => {
    const longDescription =
      'A comprehensive toolkit for managing legacy starred repositories with automated dependency inspection, archive detection, and batch governance workflows across large collections.';

    const repoWithDesc = makeRepo({
      id: 101,
      full_name: 'acme/with-description',
      description: longDescription,
      html_url: 'https://github.com/acme/with-description',
      archived: true,
      pushed_at: '2021-01-01T00:00:00Z',
    });
    const repoWithoutDesc = makeRepo({
      id: 102,
      full_name: 'acme/no-description',
      description: null,
      html_url: '',
      archived: false,
      pushed_at: '2021-06-01T00:00:00Z',
    });
    const repoBlankDesc = makeRepo({
      id: 103,
      full_name: 'acme/blank-description',
      description: '   ',
      html_url: 'not-a-url',
      archived: false,
      pushed_at: '2021-05-01T00:00:00Z',
    });
    const repoUnresolvableUrl = makeRepo({
      id: 104,
      full_name: 'invalid-single-segment',
      description: 'Has description but no valid URL',
      html_url: '',
      archived: false,
      pushed_at: '2021-04-01T00:00:00Z',
    });

    render(
      <TooltipProvider>
        <StarAnalyticsOverviewSheet
          isOpen
          initialTab="hygiene"
          onOpenChange={vi.fn()}
          repositories={[repoWithDesc, repoWithoutDesc, repoBlankDesc, repoUnresolvableUrl]}
          allCategories={categories}
          onFilterByLanguage={vi.fn()}
          onFilterByLicense={vi.fn()}
          onFilterByCategory={vi.fn()}
          onFilterUnanalyzed={vi.fn()}
          onOpenCleanupModal={vi.fn()}
          onExportTombstones={vi.fn()}
          onDeleteTombstone={vi.fn()}
          onExploreForks={vi.fn()}
          onFindSimilar={vi.fn()}
        />
      </TooltipProvider>,
    );

    // Repo with long description: clamped to 2 lines with full title tooltip
    const descEl = screen.getByTestId('hygiene-candidate-description-101');
    expect(descEl).toHaveTextContent(longDescription);
    expect(descEl).toHaveAttribute('title', longDescription);
    expect(descEl).toHaveClass('line-clamp-2');

    // Repo with null / whitespace description: graceful muted empty-state
    const noDescNull = screen.getByTestId('hygiene-candidate-no-description-102');
    expect(noDescNull).toHaveTextContent(/暂无描述|No description/i);
    const noDescBlank = screen.getByTestId('hygiene-candidate-no-description-103');
    expect(noDescBlank).toHaveTextContent(/暂无描述|No description/i);

    // View on GitHub link: uses html_url when valid
    const link101 = screen.getByTestId('hygiene-open-github-101');
    expect(link101).toHaveAttribute('href', 'https://github.com/acme/with-description');
    expect(link101).toHaveAttribute('target', '_blank');
    expect(link101).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link101).toHaveAttribute('title');
    expect(link101).toHaveAttribute('aria-label', expect.stringMatching(/acme\/with-description/));

    // View on GitHub link: falls back to https://github.com/{full_name} when html_url is empty or malformed
    expect(screen.getByTestId('hygiene-open-github-102')).toHaveAttribute(
      'href',
      'https://github.com/acme/no-description',
    );
    expect(screen.getByTestId('hygiene-open-github-103')).toHaveAttribute(
      'href',
      'https://github.com/acme/blank-description',
    );
    expect(screen.queryByTestId('hygiene-open-github-104')).not.toBeInTheDocument();

    // Clicking View on GitHub must NOT toggle the row checkbox
    const checkbox101 = screen.getByRole('checkbox', { name: 'acme/with-description' });
    expect(checkbox101).not.toBeChecked();
    fireEvent.click(link101);
    expect(checkbox101).not.toBeChecked();
  });

  it('renders description, empty state, and View on GitHub link inside StarHygieneCleanupModal without toggling checkbox', () => {
    const candidates: StarHygieneCandidate[] = [
      {
        repo: makeRepo({
          id: 201,
          full_name: 'org/modal-described',
          description: 'Modal candidate description',
          html_url: 'https://github.com/org/modal-described',
          archived: true,
        }),
        reason: 'archived',
        monthsSincePush: 28,
        hasLocalAssets: false,
        preselected: false,
      },
      {
        repo: makeRepo({
          id: 202,
          full_name: 'org/modal-empty',
          description: '',
          html_url: '',
          archived: false,
        }),
        reason: 'stale',
        monthsSincePush: 30,
        hasLocalAssets: false,
        preselected: false,
      },
    ];

    render(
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
        onStartCleanup={vi.fn()}
        onCancelCleanup={vi.fn()}
      />,
    );

    const desc201 = screen.getByTestId('cleanup-modal-candidate-description-201');
    expect(desc201).toHaveTextContent('Modal candidate description');
    expect(desc201).toHaveAttribute('title', 'Modal candidate description');

    const empty202 = screen.getByTestId('cleanup-modal-candidate-no-description-202');
    expect(empty202).toHaveTextContent(/暂无描述|No description/i);

    const link201 = screen.getByTestId('cleanup-modal-open-github-201');
    expect(link201).toHaveAttribute('href', 'https://github.com/org/modal-described');
    expect(link201).toHaveAttribute('target', '_blank');
    expect(link201).toHaveAttribute('rel', 'noopener noreferrer');

    const link202 = screen.getByTestId('cleanup-modal-open-github-202');
    expect(link202).toHaveAttribute('href', 'https://github.com/org/modal-empty');

    const checkbox201 = screen.getByRole('checkbox', { name: 'org/modal-described' });
    expect(checkbox201).not.toBeChecked();
    fireEvent.click(link201);
    expect(checkbox201).not.toBeChecked();
  });

  it('shows summary retry button for failed/cancelled items, hides when all succeed, and wraps/expands long errors', () => {
    const onStartCleanup = vi.fn();
    const longError =
      'GitHub REST API 403 Forbidden: Resource not accessible by integration token. Please check your PAT scopes before retrying this unstar operation.';

    const { rerender } = render(
      <StarHygieneCleanupModal
        isOpen
        onClose={vi.fn()}
        candidates={[]}
        runState={{
          isRunning: false,
          totalCount: 3,
          completedCount: 3,
          preserveLocalNotes: false,
          items: [
            { repoId: 1, fullName: 'org/ok', status: 'success', preservedLocally: false },
            {
              repoId: 2,
              fullName: 'org/fail',
              status: 'failed',
              errorReason: longError,
              preservedLocally: false,
            },
            { repoId: 3, fullName: 'org/cancel', status: 'cancelled', preservedLocally: false },
          ],
        }}
        onStartCleanup={onStartCleanup}
        onCancelCleanup={vi.fn()}
      />,
    );

    const retryBtn = screen.getByTestId('star-hygiene-retry-btn');
    expect(retryBtn).toBeInTheDocument();
    expect(retryBtn.textContent).toContain('2');
    fireEvent.click(retryBtn);
    expect(onStartCleanup).toHaveBeenCalledWith([2, 3], false);

    const errorEl = screen.getByTestId('star-hygiene-error-2');
    expect(errorEl).toHaveAttribute('title', longError);
    expect(errorEl.className).toContain('break-words');
    expect(errorEl.className).toContain('whitespace-pre-wrap');
    expect(errorEl.className).not.toContain('truncate');
    expect(errorEl.className).toContain('line-clamp-2');

    const toggleBtn = screen.getByTestId('star-hygiene-error-toggle-2');
    fireEvent.click(toggleBtn);
    expect(errorEl.className).not.toContain('line-clamp-2');

    rerender(
      <StarHygieneCleanupModal
        isOpen
        onClose={vi.fn()}
        candidates={[]}
        runState={{
          isRunning: false,
          totalCount: 1,
          completedCount: 1,
          preserveLocalNotes: true,
          items: [{ repoId: 1, fullName: 'org/ok', status: 'success', preservedLocally: true }],
        }}
        onStartCleanup={onStartCleanup}
        onCancelCleanup={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('star-hygiene-retry-btn')).not.toBeInTheDocument();
  });

  it('shows non-blocking truncation banner when initialSelectedIds exceeds 100', () => {
    const candidates = Array.from({ length: 105 }, (_, i) => ({
      repo: makeRepo({ id: i + 1, full_name: `org/repo-${i + 1}`, archived: true }),
      reason: 'archived' as const,
      monthsSincePush: 12,
      hasLocalAssets: false,
      preselected: true,
    }));

    render(
      <StarHygieneCleanupModal
        isOpen
        onClose={vi.fn()}
        candidates={candidates}
        initialSelectedIds={candidates.map((c) => c.repo.id)}
        runState={{
          isRunning: false,
          totalCount: 0,
          completedCount: 0,
          preserveLocalNotes: true,
          items: [],
        }}
        onStartCleanup={vi.fn()}
        onCancelCleanup={vi.fn()}
      />,
    );

    expect(screen.getByTestId('hygiene-initial-truncated-banner')).toBeInTheDocument();
    expect(screen.getByTestId('hygiene-batch-limit-banner')).toBeInTheDocument();
  });

  it('enforces 100-item selection guardrail and shows N / 100 count in StarAnalyticsOverviewSheet drawer', () => {
    const repos = Array.from({ length: 102 }, (_, i) =>
      makeRepo({ id: i + 1, full_name: `org/stale-${i + 1}`, archived: true }),
    );
    const onOpenCleanupModal = vi.fn();

    render(
      <StarAnalyticsOverviewSheet
        isOpen
        onOpenChange={vi.fn()}
        repositories={repos}
        allCategories={[]}
        initialTab="hygiene"
        onFilterByLanguage={vi.fn()}
        onFilterByLicense={vi.fn()}
        onFilterByCategory={vi.fn()}
        onFilterUnanalyzed={vi.fn()}
        onOpenCleanupModal={onOpenCleanupModal}
        onExportTombstones={vi.fn()}
        onDeleteTombstone={vi.fn()}
      />,
    );

    // Load all 102 items (40 -> 80 -> 102)
    fireEvent.click(screen.getByRole('button', { name: /加载更多|Load more/i }));
    fireEvent.click(screen.getByRole('button', { name: /加载更多|Load more/i }));

    // Select first 100
    const checkboxes = screen.getAllByRole('checkbox');
    expect(checkboxes.length).toBe(102);
    for (let i = 0; i < 100; i += 1) {
      fireEvent.click(checkboxes[i]);
    }

    expect(screen.getByTestId('drawer-hygiene-batch-limit-banner')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /100 \/ 100/ })).toBeInTheDocument();
    expect(checkboxes[100]).toBeDisabled();
  }, 15000);
});

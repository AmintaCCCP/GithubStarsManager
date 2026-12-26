import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { StarAnalyticsOverviewSheet, StarHygieneCleanupModal } from './StarHygieneCleanupModal';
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
});

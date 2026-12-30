import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repository } from '../types';
import { DialogProvider } from '../hooks/useDialog';
import { BulkActionToolbar } from './BulkActionToolbar';
import { TooltipProvider } from './ui/tooltip';

let mockStoreRepositories: Repository[] = [];
let mockSelectedIds: number[] = [];

vi.mock('../store/useAppStore', () => ({
  useAppStore: (selector?: (state: Record<string, unknown>) => unknown) => {
    const state = {
      repositories: mockStoreRepositories,
      selectedRepositories: mockSelectedIds,
      customCategories: [],
      language: 'en',
      clearSelection: vi.fn(),
      selectAllRepositories: vi.fn(),
    };
    return selector ? selector(state) : state;
  },
}));

const makeRepo = (overrides: Partial<Repository> = {}): Repository => ({
  id: 1,
  name: 'repo-1',
  full_name: 'octo/repo-1',
  description: 'Demo',
  html_url: 'https://github.com/octo/repo-1',
  stargazers_count: 10,
  forks: 1,
  forks_count: 1,
  open_issues_count: 0,
  language: 'TypeScript',
  topics: [],
  created_at: '2024-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  pushed_at: '2026-01-01T00:00:00Z',
  default_branch: 'main',
  archived: false,
  disabled: false,
  license: 'MIT',
  owner: { login: 'octo', avatar_url: 'https://example.com/a.png' },
  ...overrides,
});

describe('BulkActionToolbar single accurate bulk unstar confirmation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows exact active unstar count, irrevocable warning, and archived skip notice for mixed selection', async () => {
    const onBulkAction = vi.fn().mockResolvedValue(undefined);
    const repos = [
      makeRepo({ id: 1, name: 'active-1', archived: false }),
      makeRepo({ id: 2, name: 'active-2', archived: false }),
      makeRepo({ id: 3, name: 'archived-1', archived: true }),
    ];
    mockStoreRepositories = repos;
    mockSelectedIds = [1, 2, 3];

    render(
      <DialogProvider>
        <TooltipProvider>
          <BulkActionToolbar
            selectedCount={3}
            repositories={repos}
            onBulkAction={onBulkAction}
            onSelectAll={vi.fn()}
            onDeselectAll={vi.fn()}
            onClose={vi.fn()}
          />
        </TooltipProvider>
      </DialogProvider>,
    );

    const unstarTrigger = screen.getByRole('button', { name: /Unstar|取消星标/i });
    fireEvent.click(unstarTrigger);

    // Popover shows active count (2), not total selected (3)
    expect(screen.getByText(/Unstar 2 repositories\?|取消星标 2 个仓库/)).toBeInTheDocument();
    expect(screen.getByText(/cannot be undone|无法撤销/i)).toBeInTheDocument();
    expect(screen.getByTestId('bulk-unstar-archived-skip-notice')).toHaveTextContent(
      /1 archived repository will be skipped|已自动排除 1 个已归档仓库/i,
    );

    fireEvent.click(screen.getByRole('button', { name: /Confirm unstar|确认取消星标/i }));
    await waitFor(() => {
      expect(onBulkAction).toHaveBeenCalledWith('unstar', repos);
    });
  });

  it('omits archived skip notice when all selected repositories are active', () => {
    const repos = [
      makeRepo({ id: 1, name: 'active-1', archived: false }),
      makeRepo({ id: 2, name: 'active-2', archived: false }),
    ];
    mockStoreRepositories = repos;
    mockSelectedIds = [1, 2];

    render(
      <DialogProvider>
        <TooltipProvider>
          <BulkActionToolbar
            selectedCount={2}
            repositories={repos}
            onBulkAction={vi.fn()}
            onSelectAll={vi.fn()}
            onDeselectAll={vi.fn()}
            onClose={vi.fn()}
          />
        </TooltipProvider>
      </DialogProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: /Unstar|取消星标/i }));
    expect(screen.getByText(/Unstar 2 repositories\?|取消星标 2 个仓库/)).toBeInTheDocument();
    expect(screen.queryByTestId('bulk-unstar-archived-skip-notice')).not.toBeInTheDocument();
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BulkActionToolbar } from './BulkActionToolbar';
import type { Repository } from '../types';

const mocks = vi.hoisted(() => ({
  useAppStore: vi.fn(),
  toast: vi.fn(),
  confirm: vi.fn(),
}));

vi.mock('../store/useAppStore', () => ({
  useAppStore: (selector: (s: unknown) => unknown) => mocks.useAppStore(selector),
}));

vi.mock('../hooks/useDialog', () => ({
  useDialog: () => ({ toast: mocks.toast, confirm: mocks.confirm }),
}));

vi.mock('../plugins/hooks/usePluginActions', () => ({
  usePluginActions: () => ({ actions: [] }),
}));

vi.mock('../plugins/hooks/usePluginExporters', () => ({
  usePluginExporters: () => ({ exporters: [] }),
}));

const makeRepo = (id: number, overrides: Partial<Repository> = {}): Repository => ({
  id,
  name: `repo-${id}`,
  full_name: `owner/repo-${id}`,
  description: 'Repository description',
  html_url: `https://github.com/owner/repo-${id}`,
  stargazers_count: 10,
  forks_count: 1,
  forks: 1,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  pushed_at: '2026-01-03T00:00:00.000Z',
  owner: { login: 'owner', avatar_url: 'https://example.com/avatar.png' },
  topics: [],
  ...overrides,
});

describe('BulkActionToolbar archived unstar guard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.useAppStore.mockImplementation((selector: (s: unknown) => unknown) =>
      selector({ language: 'zh' }));
  });

  it('disables the Unstar button with archived tooltip and aria-label when allSelectedArchived is true', async () => {
    const user = userEvent.setup();
    const onBulkAction = vi.fn().mockResolvedValue(undefined);
    const archivedRepo = makeRepo(1, { archived: true });

    render(
      <BulkActionToolbar
        selectedCount={1}
        repositories={[archivedRepo]}
        allSelectedArchived={true}
        onSelectAll={vi.fn()}
        onDeselectAll={vi.fn()}
        onBulkAction={onBulkAction}
        onClose={vi.fn()}
      />,
    );

    const unstarButton = screen.getByRole('button', {
      name: '所选仓库均已归档，无法取消 Star（GitHub 限制）',
    });
    expect(unstarButton).toBeDisabled();
    expect(unstarButton).toHaveAttribute('title', '所选仓库均已归档，无法取消 Star（GitHub 限制）');

    await user.click(unstarButton);
    expect(onBulkAction).not.toHaveBeenCalled();
  });

  it('enables the Unstar button for mixed or non-archived selections and triggers unstar on double click', async () => {
    const user = userEvent.setup();
    const onBulkAction = vi.fn().mockResolvedValue(undefined);
    const repos = [makeRepo(1, { archived: true }), makeRepo(2, { archived: false })];

    render(
      <BulkActionToolbar
        selectedCount={2}
        repositories={repos}
        allSelectedArchived={false}
        onSelectAll={vi.fn()}
        onDeselectAll={vi.fn()}
        onBulkAction={onBulkAction}
        onClose={vi.fn()}
      />,
    );

    const unstarButton = screen.getByRole('button', { name: '取消 Star' });
    expect(unstarButton).toBeEnabled();

    await user.click(unstarButton);
    expect(onBulkAction).not.toHaveBeenCalled();
    await user.click(unstarButton);
    expect(onBulkAction).toHaveBeenCalledWith('unstar', repos);
  });
});

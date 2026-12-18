import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HeaderMenuItem } from '../../types';

const DEFAULT_MENUS: HeaderMenuItem[] = [
  { id: 'repositories', visible: true, order: 0 },
  { id: 'gists', visible: true, order: 1 },
  { id: 'releases', visible: true, order: 2 },
  { id: 'forks', visible: true, order: 3 },
  { id: 'subscription', visible: true, order: 4 },
  { id: 'settings', visible: true, order: 5 },
];

const mocks = vi.hoisted(() => {
  const state = {
    headerMenuConfig: [] as HeaderMenuItem[],
    setHeaderMenuConfig: vi.fn(),
  };
  const useAppStore = (selector?: (s: typeof state) => unknown) =>
    selector ? selector(state) : state;
  return { state, useAppStore };
});

vi.mock('../../store/useAppStore', () => ({ useAppStore: mocks.useAppStore }));

import { makeT } from '../../i18n/useT';
import { MenuManagementPanel } from './MenuManagementPanel';

const t = makeT('en', 'app');

describe('MenuManagementPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.state.headerMenuConfig = DEFAULT_MENUS.map((item) => ({ ...item }));
  });

  it('renders the FolderGit2 icon for Repositories matching Header', () => {
    render(<MenuManagementPanel t={t} />);

    const reposLabel = screen.getByText('Repositories');
    const row = reposLabel.closest('[draggable="true"]');
    expect(row).not.toBeNull();
    expect(row?.querySelector('svg.lucide-folder-git-2')).toBeInTheDocument();
    expect(row?.querySelector('svg.lucide-search')).not.toBeInTheDocument();
  });
});

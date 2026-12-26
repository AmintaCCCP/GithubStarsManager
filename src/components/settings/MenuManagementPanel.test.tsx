import { fireEvent, render, screen } from '@testing-library/react';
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
    const row = reposLabel.closest('[draggable]');
    expect(row).not.toBeNull();
    expect(row).toHaveAttribute('draggable', 'false');
    expect(row?.querySelector('svg.lucide-folder-git-2')).toBeInTheDocument();
    expect(row?.querySelector('svg.lucide-search')).not.toBeInTheDocument();
  });

  it('arms dragging only via the drag handle and disarms on pointerup or blur', () => {
    render(<MenuManagementPanel t={t} />);

    const reposLabel = screen.getByText('Repositories');
    const row = reposLabel.closest('[draggable]') as HTMLElement;
    expect(row).toHaveAttribute('draggable', 'false');

    // Drag start without arming handle is prevented
    const unarmedDrag = new Event('dragstart', { bubbles: true, cancelable: true });
    row.dispatchEvent(unarmedDrag);
    expect(unarmedDrag.defaultPrevented).toBe(true);

    // Pressing the drag handle arms draggable="true"
    const handle = screen.getByRole('button', { name: 'Drag Repositories to reorder' });
    fireEvent.pointerDown(handle);
    expect(row).toHaveAttribute('draggable', 'true');

    // Global pointerup disarms
    fireEvent.pointerUp(window);
    expect(row).toHaveAttribute('draggable', 'false');

    // Re-arm and verify window blur also disarms
    fireEvent.pointerDown(handle);
    expect(row).toHaveAttribute('draggable', 'true');
    fireEvent.blur(window);
    expect(row).toHaveAttribute('draggable', 'false');
  });

  it('announces localized menu labels in ARIA attributes instead of hardcoded Chinese', () => {
    const tJa = makeT('ja', 'app');
    render(<MenuManagementPanel t={tJa} />);

    const reposLabel = tJa('header.menu-repositories');
    const gistsLabel = tJa('header.menu-gists');
    expect(
      screen.getByRole('button', {
        name: tJa('menuManagementPanel.move-v1-up', { v1: reposLabel }),
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: tJa('menuManagementPanel.move-v1-down', { v1: gistsLabel }),
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('switch', {
        name: tJa('menuManagementPanel.toggle-v1-visibility', { v1: gistsLabel }),
      }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /仓库/ })).not.toBeInTheDocument();
  });

  it('omits the duplicate Menu Management section heading because the active sub-tab already shows it', () => {
    render(<MenuManagementPanel t={t} />);
    expect(
      screen.queryByRole('heading', { name: t('menuManagementPanel.menu-management') }),
    ).not.toBeInTheDocument();
  });
});

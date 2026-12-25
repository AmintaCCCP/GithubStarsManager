import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppState, HeaderMenuItem } from '../types';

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
    user: {
      id: 1,
      login: 'octocat',
      name: 'Octocat',
      avatar_url: 'https://avatars.githubusercontent.com/u/1',
    },
    themeMode: 'system' as AppState['themeMode'],
    currentView: 'repositories' as AppState['currentView'],
    headerMenuConfig: [] as HeaderMenuItem[],
    language: 'en' as const,
    setThemeMode: vi.fn(),
    setCurrentView: vi.fn(),
    logout: vi.fn(),
  };

  const dialog = {
    confirm: vi.fn().mockResolvedValue(false),
    toast: vi.fn(),
  };

  const accountProfiles = {
    profiles: [] as Array<{ id: string; name?: string; login?: string; avatarUrl?: string }>,
    activeProfileId: 'default',
    isSwitching: false,
    removingProfileIds: [] as string[],
    switchAccount: vi.fn(),
    addAccount: vi.fn(),
    removeProfile: vi.fn(),
  };

  const useAppStore = (selector?: (s: typeof state) => unknown) =>
    selector ? selector(state) : state;

  return { state, dialog, accountProfiles, useAppStore };
});

vi.mock('../store/useAppStore', () => ({ useAppStore: mocks.useAppStore }));
vi.mock('../hooks/useDialog', () => ({
  useDialog: () => mocks.dialog,
  useOptionalDialog: () => mocks.dialog,
}));
vi.mock('../hooks/useAccountProfiles', () => ({
  useAccountProfiles: () => mocks.accountProfiles,
}));
vi.mock('../services/electronProxy', () => ({
  isElectron: () => false,
}));
vi.mock('./AddAccountModal', () => ({
  AddAccountModal: ({ open }: { open: boolean }) =>
    open ? <div data-testid="add-account-modal" /> : null,
}));

import { TooltipProvider } from './ui/tooltip';
import { Header } from './Header';
import {
  _resetSettingsDirtyRegistryForTests,
  setGlobalSettingsDirtyEntry,
  setGlobalSettingsDirtyMeta,
} from './settings/SettingsDirtyContext';

const mockLgMatchMedia = (matchesLg: boolean) => {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query === '(min-width: 1024px)' ? matchesLg : false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
};

const renderHeader = () =>
  render(
    <TooltipProvider delayDuration={0}>
      <Header />
    </TooltipProvider>,
  );

describe('Header', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.state.themeMode = 'system';
    mocks.state.currentView = 'repositories';
    mocks.state.headerMenuConfig = DEFAULT_MENUS.map((item) => ({ ...item }));
    mocks.state.language = 'en';
    mocks.state.setThemeMode = vi.fn((mode: AppState['themeMode']) => {
      mocks.state.themeMode = mode;
    });
    mocks.dialog.confirm.mockResolvedValue(false);
    mocks.accountProfiles.profiles = [];
    mocks.accountProfiles.activeProfileId = 'default';
    _resetSettingsDirtyRegistryForTests();
    mockLgMatchMedia(true);
  });

  it('uses FolderGit2 for Repositories, shows nav labels from lg, and omits native title attributes', () => {
    renderHeader();

    const reposButton = screen.getByRole('button', { name: 'Repositories' });
    expect(reposButton).not.toHaveAttribute('title');

    const icon = reposButton.querySelector('svg');
    expect(icon).toHaveClass('lucide-folder-git-2');
    expect(icon).not.toHaveClass('lucide-search');

    const labelSpan = reposButton.querySelector('span');
    expect(labelSpan).toHaveTextContent('Repositories');
    expect(labelSpan).toHaveClass('hidden', 'lg:inline');
    expect(labelSpan).not.toHaveClass('xl:inline');
  });

  it('shows Radix tooltips for icon-only desktop nav tabs below lg and omits them at lg+', async () => {
    const user = userEvent.setup();
    mockLgMatchMedia(false);

    const { unmount } = renderHeader();
    const reposButton = screen.getByRole('button', { name: 'Repositories' });
    expect(reposButton).not.toHaveAttribute('title');

    await user.hover(reposButton);
    expect(await screen.findByRole('tooltip', { name: 'Repositories' })).toBeInTheDocument();
    unmount();

    mockLgMatchMedia(true);
    renderHeader();
    await user.hover(screen.getByRole('button', { name: 'Repositories' }));
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('places the mobile menu trigger in the left logo group with start-aligned menu items', async () => {
    const user = userEvent.setup();
    renderHeader();

    const menuButton = screen.getByRole('button', { name: 'Menu' });
    const logoImg = screen.getByAltText('GitHub Stars Manager');
    const logoGroup = logoImg.closest('div')?.parentElement;
    expect(logoGroup).toContainElement(menuButton);
    expect(
      menuButton.compareDocumentPosition(logoImg) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await user.click(menuButton);
    const menuContent = await screen.findByRole('menu');
    expect(menuContent).toHaveAttribute('data-align', 'start');
    expect(screen.getByRole('menuitem', { name: 'Repositories' })).toBeInTheDocument();
  });

  it('cycles themeMode system -> light -> dark -> system with matching icons and localized tooltip/aria-label', async () => {
    const user = userEvent.setup();
    const { rerender } = renderHeader();

    const getThemeButton = () => screen.getByRole('button', { name: /^Theme:/ });

    // Initial: system -> next: light
    expect(getThemeButton()).toHaveAttribute(
      'aria-label',
      'Theme: Follow system (click to switch to Light)',
    );
    expect(getThemeButton().querySelector('svg')).toHaveClass('lucide-monitor-cog');

    await user.hover(getThemeButton());
    expect(
      await screen.findByRole('tooltip', {
        name: 'Theme: Follow system (click to switch to Light)',
      }),
    ).toBeInTheDocument();

    // Click 1: system -> light
    await user.click(getThemeButton());
    expect(mocks.state.setThemeMode).toHaveBeenNthCalledWith(1, 'light');
    rerender(
      <TooltipProvider delayDuration={0}>
        <Header />
      </TooltipProvider>,
    );
    await waitFor(() => {
      expect(getThemeButton()).toHaveAttribute(
        'aria-label',
        'Theme: Light (click to switch to Dark)',
      );
    });
    expect(getThemeButton().querySelector('svg')).toHaveClass('lucide-sun');

    // Click 2: light -> dark
    await user.click(getThemeButton());
    expect(mocks.state.setThemeMode).toHaveBeenNthCalledWith(2, 'dark');
    rerender(
      <TooltipProvider delayDuration={0}>
        <Header />
      </TooltipProvider>,
    );
    await waitFor(() => {
      expect(getThemeButton()).toHaveAttribute(
        'aria-label',
        'Theme: Dark (click to switch to Follow system)',
      );
    });
    expect(getThemeButton().querySelector('svg')).toHaveClass('lucide-moon');

    // Click 3: dark -> system
    await user.click(getThemeButton());
    expect(mocks.state.setThemeMode).toHaveBeenNthCalledWith(3, 'system');
  });

  it('mounts AddAccountModal lazily only after clicking Add account', async () => {
    const user = userEvent.setup();
    renderHeader();

    expect(screen.queryByTestId('add-account-modal')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Octocat, Account menu' }));
    const addAccountItem = await screen.findByRole('menuitem', { name: 'Add Account' });
    await user.click(addAccountItem);

    expect(await screen.findByTestId('add-account-modal')).toBeInTheDocument();
  });

  it('renders brand labels as spans instead of h1 and uses visible-username-first account menu aria-label', () => {
    renderHeader();

    expect(screen.queryAllByRole('heading', { level: 1 })).toHaveLength(0);
    const accountBtn = screen.getByRole('button', { name: 'Octocat, Account menu' });
    expect(accountBtn).toBeInTheDocument();
    const avatarImg = accountBtn.querySelector('img');
    if (avatarImg) {
      expect(avatarImg).toHaveAttribute('alt', '');
    }
  });

  it('groups remove-account items under a Danger zone label with destructive styling', async () => {
    const user = userEvent.setup();
    mocks.accountProfiles.profiles = [
      { id: 'default', name: 'Octocat', login: 'octocat' },
      { id: 'alt', name: 'AltUser', login: 'altuser' },
    ];
    renderHeader();

    await user.click(screen.getByRole('button', { name: 'Octocat, Account menu' }));
    await user.hover(await screen.findByRole('menuitem', { name: 'Switch Account' }));
    expect(await screen.findByText('Danger zone')).toBeInTheDocument();

    const removeItem = screen.getByRole('menuitem', { name: /Remove account: altuser/i });
    expect(removeItem.className).toContain('text-destructive');
  });

  it('shows amber unsaved dot on Settings nav item and intercepts nav, account switch, and logout when dirty', async () => {
    const user = userEvent.setup();
    const onDiscard = vi.fn();
    mocks.state.currentView = 'settings';
    mocks.accountProfiles.profiles = [
      { id: 'default', name: 'Octocat', login: 'octocat' },
      { id: 'alt', name: 'AltUser', login: 'altuser' },
    ];
    setGlobalSettingsDirtyMeta({ tabLabel: 'Vector Search', sectionId: 'aiSearch' });
    setGlobalSettingsDirtyEntry({ isDirty: true, onDiscard });

    renderHeader();

    expect(screen.getByTestId('settings-nav-dirty-dot')).toBeInTheDocument();

    // 1. Clicking Repositories while dirty -> cancel -> stays on settings
    mocks.dialog.confirm.mockResolvedValueOnce(false);
    await user.click(screen.getByRole('button', { name: 'Repositories' }));
    expect(mocks.dialog.confirm).toHaveBeenCalledTimes(1);
    expect(mocks.state.setCurrentView).not.toHaveBeenCalled();

    // 2. Switching account while dirty -> cancel -> does not switch
    mocks.dialog.confirm.mockResolvedValueOnce(false);
    await user.click(screen.getByRole('button', { name: 'Octocat, Account menu' }));
    await user.hover(await screen.findByRole('menuitem', { name: 'Switch Account' }));
    const altUserItems = await screen.findAllByRole('menuitem', { name: /altuser/i });
    const switchAltItem = altUserItems.find((el) => !/remove account/i.test(el.textContent ?? ''));
    expect(switchAltItem).toBeDefined();
    fireEvent.click(switchAltItem!);
    await waitFor(() => {
      expect(mocks.dialog.confirm).toHaveBeenCalledTimes(2);
    });
    expect(mocks.accountProfiles.switchAccount).not.toHaveBeenCalled();

    // 3. Logout while dirty -> cancel logout confirmation -> does not prompt settings guard, discard, or logout
    mocks.dialog.confirm.mockResolvedValueOnce(false);
    await user.click(screen.getByRole('button', { name: 'Octocat, Account menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Logout' }));
    await waitFor(() => {
      expect(mocks.dialog.confirm).toHaveBeenCalledTimes(3);
    });
    expect(mocks.dialog.confirm).toHaveBeenNthCalledWith(
      3,
      'Logout Confirmation',
      expect.any(String),
      expect.objectContaining({ type: 'warning' }),
    );
    expect(onDiscard).not.toHaveBeenCalled();
    expect(mocks.state.logout).not.toHaveBeenCalled();

    // 4. Clicking Repositories while dirty -> discard -> navigates away
    mocks.dialog.confirm.mockResolvedValueOnce(true);
    await user.click(screen.getByRole('button', { name: 'Repositories' }));
    await waitFor(() => {
      expect(onDiscard).toHaveBeenCalledTimes(1);
      expect(mocks.state.setCurrentView).toHaveBeenCalledWith('repositories');
    });
  });

  it('asks for logout confirmation before settings leave guard so cancelling logout never saves or discards drafts', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(true);
    const onDiscard = vi.fn();
    mocks.state.currentView = 'settings';
    setGlobalSettingsDirtyMeta({ tabLabel: 'Vector Search', sectionId: 'aiSearch' });
    setGlobalSettingsDirtyEntry({ isDirty: true, onSave, onDiscard });

    renderHeader();

    // 1. Cancel logout confirmation -> never invokes settings leave guard, onSave, onDiscard, or logout
    mocks.dialog.confirm.mockResolvedValueOnce(false);
    await user.click(screen.getByRole('button', { name: 'Octocat, Account menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Logout' }));

    await waitFor(() => {
      expect(mocks.dialog.confirm).toHaveBeenCalledTimes(1);
    });
    expect(mocks.dialog.confirm).toHaveBeenNthCalledWith(
      1,
      'Logout Confirmation',
      expect.any(String),
      expect.objectContaining({ type: 'warning' }),
    );
    expect(onSave).not.toHaveBeenCalled();
    expect(onDiscard).not.toHaveBeenCalled();
    expect(mocks.state.logout).not.toHaveBeenCalled();

    // 2. Confirm logout -> cancel settings leave guard -> still does not save, discard, or logout
    mocks.dialog.confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await user.click(screen.getByRole('button', { name: 'Octocat, Account menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Logout' }));

    await waitFor(() => {
      expect(mocks.dialog.confirm).toHaveBeenCalledTimes(3);
    });
    expect(mocks.dialog.confirm).toHaveBeenNthCalledWith(
      2,
      'Logout Confirmation',
      expect.any(String),
      expect.objectContaining({ type: 'warning' }),
    );
    expect(mocks.dialog.confirm).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining('Vector Search'),
      expect.any(String),
      expect.objectContaining({ type: 'danger' }),
    );
    expect(onSave).not.toHaveBeenCalled();
    expect(onDiscard).not.toHaveBeenCalled();
    expect(mocks.state.logout).not.toHaveBeenCalled();

    // 3. Confirm logout -> discard settings draft -> discards and completes logout
    mocks.dialog.confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(true);
    await user.click(screen.getByRole('button', { name: 'Octocat, Account menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Logout' }));

    await waitFor(() => {
      expect(onDiscard).toHaveBeenCalledTimes(1);
      expect(mocks.state.logout).toHaveBeenCalledTimes(1);
    });
    expect(onSave).not.toHaveBeenCalled();
  });
});

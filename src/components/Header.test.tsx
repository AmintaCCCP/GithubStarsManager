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
import { expectLabelInAccessibleName } from '../test/accessibleNameHelpers';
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

    // 3. Logout while dirty -> single combined confirmation -> cancel -> does not discard or logout
    mocks.dialog.confirm.mockResolvedValueOnce(false);
    await user.click(screen.getByRole('button', { name: 'Octocat, Account menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Logout' }));
    await waitFor(() => {
      expect(mocks.dialog.confirm).toHaveBeenCalledTimes(3);
    });
    expect(mocks.dialog.confirm).toHaveBeenNthCalledWith(
      3,
      'Unsaved changes in Vector Search',
      expect.stringContaining('Logout'),
      expect.objectContaining({ type: 'danger', confirmText: 'Discard & log out' }),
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

  it('merges unsaved settings warning and logout confirmation into a single dialog with save/discard/cancel paths', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(true);
    const onDiscard = vi.fn();
    mocks.state.currentView = 'settings';
    setGlobalSettingsDirtyMeta({ tabLabel: 'Vector Search', sectionId: 'aiSearch' });
    setGlobalSettingsDirtyEntry({ isDirty: true, onSave, onDiscard });

    renderHeader();

    // 1. Cancel combined dialog -> never invokes onSave, onDiscard, or logout
    mocks.dialog.confirm.mockResolvedValueOnce(false);
    await user.click(screen.getByRole('button', { name: 'Octocat, Account menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Logout' }));

    await waitFor(() => {
      expect(mocks.dialog.confirm).toHaveBeenCalledTimes(1);
    });
    expect(mocks.dialog.confirm).toHaveBeenNthCalledWith(
      1,
      'Unsaved changes in Vector Search',
      expect.any(String),
      expect.objectContaining({
        type: 'danger',
        confirmText: 'Discard & log out',
        extraActionText: 'Save & log out',
      }),
    );
    expect(onSave).not.toHaveBeenCalled();
    expect(onDiscard).not.toHaveBeenCalled();
    expect(mocks.state.logout).not.toHaveBeenCalled();

    // 2. Choose "Save & log out" when validation fails -> aborts logout
    onSave.mockResolvedValueOnce(false);
    mocks.dialog.confirm.mockImplementationOnce(
      async (_title, _msg, options?: { onExtraAction?: () => Promise<boolean> }) => {
        await options?.onExtraAction?.();
        return false;
      },
    );
    await user.click(screen.getByRole('button', { name: 'Octocat, Account menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Logout' }));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });
    expect(mocks.state.logout).not.toHaveBeenCalled();

    // 3. Choose "Save & log out" when save succeeds -> logs out in one dialog
    onSave.mockResolvedValueOnce(true);
    mocks.dialog.confirm.mockImplementationOnce(
      async (_title, _msg, options?: { onExtraAction?: () => Promise<boolean> }) => {
        await options?.onExtraAction?.();
        return false;
      },
    );
    await user.click(screen.getByRole('button', { name: 'Octocat, Account menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Logout' }));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(2);
      expect(mocks.state.logout).toHaveBeenCalledTimes(1);
    });
    expect(onDiscard).not.toHaveBeenCalled();

    // 4. Choose "Discard & log out" -> discards and completes logout in one dialog
    setGlobalSettingsDirtyEntry({ isDirty: true, onSave, onDiscard });
    mocks.dialog.confirm.mockResolvedValueOnce(true);
    await user.click(screen.getByRole('button', { name: 'Octocat, Account menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Logout' }));

    await waitFor(() => {
      expect(onDiscard).toHaveBeenCalledTimes(1);
      expect(mocks.state.logout).toHaveBeenCalledTimes(2);
    });
  });

  it('uses the standard single logout confirmation when settings are not dirty', async () => {
    const user = userEvent.setup();
    mocks.state.currentView = 'repositories';
    mocks.dialog.confirm.mockResolvedValueOnce(true);

    renderHeader();

    await user.click(screen.getByRole('button', { name: 'Octocat, Account menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Logout' }));

    await waitFor(() => {
      expect(mocks.dialog.confirm).toHaveBeenCalledTimes(1);
      expect(mocks.state.logout).toHaveBeenCalledTimes(1);
    });
    expect(mocks.dialog.confirm).toHaveBeenCalledWith(
      'Logout Confirmation',
      expect.any(String),
      expect.objectContaining({ type: 'warning' }),
    );
  });

  it('hides decorative kbd and unread badge from accessible name computation while preserving shortcut and unread semantics', () => {
    renderHeader();

    const commandPaletteBtn = screen.getByRole('button', { name: 'Command Palette' });
    expect(commandPaletteBtn).toHaveAttribute('aria-keyshortcuts', 'Control+K Meta+K');
    const kbd = commandPaletteBtn.querySelector('kbd');
    expect(kbd).toHaveAttribute('aria-hidden', 'true');
    expectLabelInAccessibleName(commandPaletteBtn, 'Command Palette');

    const inboxTrigger = screen.getByTestId('header-watch-inbox-trigger');
    expect(inboxTrigger).toHaveAttribute('aria-label', expect.stringContaining('Watch Inbox'));
    expectLabelInAccessibleName(inboxTrigger, 'Watch Inbox');
  });
});

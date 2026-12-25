import { render, screen, waitFor } from '@testing-library/react';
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

  const useAppStore = (selector?: (s: typeof state) => unknown) =>
    selector ? selector(state) : state;

  return { state, useAppStore };
});

vi.mock('../store/useAppStore', () => ({ useAppStore: mocks.useAppStore }));
vi.mock('../hooks/useDialog', () => ({
  useDialog: () => ({
    confirm: vi.fn().mockResolvedValue(false),
    toast: vi.fn(),
  }),
}));
vi.mock('../hooks/useAccountProfiles', () => ({
  useAccountProfiles: () => ({
    profiles: [],
    activeProfileId: 'default',
    isSwitching: false,
    removingProfileIds: [],
    switchAccount: vi.fn(),
    addAccount: vi.fn(),
    removeProfile: vi.fn(),
  }),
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
});

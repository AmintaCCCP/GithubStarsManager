import { useSyncExternalStore } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GeneralPanel } from './GeneralPanel';
import { SettingsDirtyContext, type SettingsDirtyRegistration } from './SettingsDirtyContext';
import { makeT } from '../../i18n/useT';
import { expectLabelInAccessibleName } from '../../test/accessibleNameHelpers';

const mocks = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let version = 0;
  return {
    getCurrentUser: vi.fn(),
    setUser: vi.fn(),
    setGitHubToken: vi.fn(),
    setAutoUpdateCheckEnabled: vi.fn(),
    toast: vi.fn(),
    backend: { isAvailable: false, syncSettings: vi.fn() },
    storedGitHubToken: null as string | null,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getVersion: () => version,
    setStoredGitHubToken: (token: string | null) => {
      mocks.storedGitHubToken = token;
      version += 1;
      for (const listener of listeners) listener();
    },
    desktopState: {
      supported: false,
      loading: false,
      saving: false,
      error: null as string | null,
      prefs: {
        autoLaunch: false,
        closeToTray: false,
        minimizeToTray: true,
        globalQuickSearchEnabled: true,
        globalQuickSearchShortcut: 'CommandOrControl+Shift+K',
        clipboardFocusDetectEnabled: false,
      },
    },
    toggleClipboardFocusDetect: vi.fn(),
  };
});

vi.mock('../../store/useAppStore', () => ({
  useAppStore: (selector?: (state: unknown) => unknown) => {
    useSyncExternalStore(mocks.subscribe, mocks.getVersion, mocks.getVersion);
    const state = {
      language: 'en',
      user: { id: 1, login: 'octocat', avatar_url: '', name: 'Octocat' },
      githubToken: mocks.storedGitHubToken,
      setUser: mocks.setUser,
      setGitHubToken: mocks.setGitHubToken,
      autoUpdateCheckEnabled: true,
      setAutoUpdateCheckEnabled: mocks.setAutoUpdateCheckEnabled,
    };
    return selector ? selector(state) : state;
  },
}));

vi.mock('../../hooks/useDialog', () => ({
  useDialog: () => ({ toast: mocks.toast }),
}));

vi.mock('../../services/githubApi', () => ({
  GITHUB_TOKEN_INVALID_ERROR: 'GitHub token expired or invalid',
  GitHubApiService: class {
    private token: string;
    constructor(token: string) {
      this.token = token;
    }
    setReportAuthStatus() {}
    getCurrentUser() {
      return mocks.getCurrentUser(this.token);
    }
  },
}));

vi.mock('../../services/backendAdapter', () => ({ backend: mocks.backend }));

vi.mock('../../features/settings/hooks/useDesktopActions', () => ({
  useDesktopActions: () => ({
    ...mocks.desktopState,
    toggleAutoLaunch: vi.fn(),
    setCloseToTray: vi.fn(),
    toggleCloseToTray: vi.fn(),
    toggleMinimizeToTray: vi.fn(),
    toggleGlobalQuickSearch: vi.fn(),
    setGlobalQuickSearchShortcut: vi.fn(),
    resetGlobalQuickSearchShortcut: vi.fn(),
    toggleClipboardFocusDetect: mocks.toggleClipboardFocusDetect,
  }),
}));

vi.mock('../UpdateChecker', () => ({
  UpdateChecker: ({ renderRow }: { renderRow: (trigger: React.ReactNode) => React.ReactNode }) => (
    <>{renderRow(<button type="button">Check updates</button>)}</>
  ),
}));

const t = makeT('en', 'app');

describe('GeneralPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.desktopState.supported = false;
    mocks.desktopState.prefs.globalQuickSearchEnabled = true;
    mocks.desktopState.prefs.globalQuickSearchShortcut = 'CommandOrControl+Shift+K';
    mocks.storedGitHubToken = null;
    mocks.backend.isAvailable = false;
    mocks.backend.syncSettings.mockResolvedValue(undefined);
    mocks.setGitHubToken.mockImplementation((token: string | null) => {
      mocks.setStoredGitHubToken(token);
    });
    mocks.getCurrentUser.mockResolvedValue({
      id: 1,
      login: 'octocat',
      avatar_url: '',
      name: 'Octocat',
    });
  });

  it('displays the saved GitHub token masked by default and reveals it via the visibility toggle without marking dirty', () => {
    mocks.storedGitHubToken = 'ghp_saved_display_token';
    const holder: { current: SettingsDirtyRegistration | null } = { current: null };
    const registerDirtyState = (entry: SettingsDirtyRegistration | null) => {
      holder.current = entry;
    };

    render(
      <SettingsDirtyContext value={{ registerDirtyState }}>
        <GeneralPanel t={t} />
      </SettingsDirtyContext>,
    );

    const input = document.getElementById('settings-github-token') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input).toHaveValue('ghp_saved_display_token');
    expect(input).toHaveAttribute('type', 'password');
    expect(input).toHaveAttribute('autocomplete', 'new-password');
    expect(holder.current?.isDirty).toBe(false);

    const toggle = screen.getByRole('button', { name: /Show|显示/ });
    fireEvent.click(toggle);
    expect(input).toHaveAttribute('type', 'text');
    expect(input).toHaveValue('ghp_saved_display_token');
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(holder.current?.isDirty).toBe(false);
  });

  it('keeps the global quick search shortcut recorder editable while quick search is disabled', () => {
    mocks.desktopState.supported = true;
    mocks.desktopState.prefs.globalQuickSearchEnabled = false;
    mocks.desktopState.prefs.globalQuickSearchShortcut = 'CommandOrControl+Shift+P';

    render(<GeneralPanel t={t} />);

    expect(screen.getByTestId('global-quick-search-recorder')).toBeEnabled();
    expect(
      screen.getByRole('button', { name: t('generalPanel.quick-search-reset-default') }),
    ).toBeEnabled();
  });

  it('integrates with real useGitHubTokenActions for initial echo, async hydration, visibility toggle, dirty guard, and discard', async () => {
    const holder: { current: SettingsDirtyRegistration | null } = { current: null };
    const registerDirtyState = (entry: SettingsDirtyRegistration | null) => {
      holder.current = entry;
    };

    // 1. Initial echo when a GitHub token is already saved in store
    mocks.storedGitHubToken = 'ghp_real_initial_token';
    const { unmount } = render(
      <SettingsDirtyContext value={{ registerDirtyState }}>
        <GeneralPanel t={t} />
      </SettingsDirtyContext>,
    );

    const initialInput = document.getElementById('settings-github-token') as HTMLInputElement;
    expect(initialInput).toHaveValue('ghp_real_initial_token');
    expect(initialInput).toHaveAttribute('type', 'password');
    expect(holder.current?.isDirty).toBe(false);

    unmount();

    // 2. Async hydration from null -> saved token syncs without marking dirty
    mocks.storedGitHubToken = null;
    render(
      <SettingsDirtyContext value={{ registerDirtyState }}>
        <GeneralPanel t={t} />
      </SettingsDirtyContext>,
    );

    const input = document.getElementById('settings-github-token') as HTMLInputElement;
    expect(input).toHaveValue('');
    expect(input).toHaveAttribute('type', 'password');
    expect(holder.current?.isDirty).toBe(false);

    act(() => {
      mocks.setStoredGitHubToken('ghp_real_hydrated_token');
    });

    await waitFor(() => {
      expect(input).toHaveValue('ghp_real_hydrated_token');
    });
    expect(input).toHaveAttribute('type', 'password');
    expect(holder.current?.isDirty).toBe(false);

    // 3. Visibility toggle reveals full plaintext token without marking dirty
    const toggle = screen.getByRole('button', { name: /Show|显示/ });
    fireEvent.click(toggle);
    expect(input).toHaveAttribute('type', 'text');
    expect(input).toHaveValue('ghp_real_hydrated_token');
    expect(holder.current?.isDirty).toBe(false);

    // 4. Entering a new draft marks dirty; onDiscard restores saved token and clears dirty
    fireEvent.change(input, { target: { value: 'ghp_unsaved_draft_token' } });
    await waitFor(() => {
      expect(input).toHaveValue('ghp_unsaved_draft_token');
      expect(holder.current?.isDirty).toBe(true);
    });

    act(() => {
      holder.current?.onDiscard?.();
    });

    await waitFor(() => {
      expect(input).toHaveValue('ghp_real_hydrated_token');
      expect(holder.current?.isDirty).toBe(false);
    });

    // 5. Clearing a saved token marks dirty; onDiscard restores saved token and clears dirty
    fireEvent.change(input, { target: { value: '' } });
    await waitFor(() => {
      expect(input).toHaveValue('');
      expect(holder.current?.isDirty).toBe(true);
    });

    act(() => {
      holder.current?.onDiscard?.();
    });

    await waitFor(() => {
      expect(input).toHaveValue('ghp_real_hydrated_token');
      expect(holder.current?.isDirty).toBe(false);
    });
  });

  it('registers with SettingsDirtyContext when a token draft is entered and supports save/discard', async () => {
    const holder: { current: SettingsDirtyRegistration | null } = { current: null };
    const registerDirtyState = (entry: SettingsDirtyRegistration | null) => {
      holder.current = entry;
    };

    render(
      <SettingsDirtyContext value={{ registerDirtyState }}>
        <GeneralPanel t={t} />
      </SettingsDirtyContext>,
    );

    expect(holder.current?.isDirty).toBe(false);

    const input = document.getElementById('settings-github-token') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'ghp_draft_token_123' } });

    await waitFor(() => {
      expect(holder.current?.isDirty).toBe(true);
    });

    await act(async () => {
      await holder.current?.onSave?.();
    });
    expect(mocks.getCurrentUser).toHaveBeenCalledWith('ghp_draft_token_123');
    expect(mocks.setGitHubToken).toHaveBeenCalledWith('ghp_draft_token_123');

    await waitFor(() => {
      expect(input).toHaveValue('ghp_draft_token_123');
      expect(holder.current?.isDirty).toBe(false);
    });

    fireEvent.change(input, { target: { value: 'ghp_another_draft' } });
    await waitFor(() => {
      expect(holder.current?.isDirty).toBe(true);
    });

    act(() => {
      holder.current?.onDiscard?.();
    });
    await waitFor(() => {
      expect(input).toHaveValue('ghp_draft_token_123');
      expect(holder.current?.isDirty).toBe(false);
    });
  });

  it('Issue #900: displays stored token without marking dirty and stays clean after save and remount', async () => {
    mocks.storedGitHubToken = 'ghp_existing_docker_token';
    const holder: { current: SettingsDirtyRegistration | null } = { current: null };
    const registerDirtyState = (entry: SettingsDirtyRegistration | null) => {
      holder.current = entry;
    };

    const { unmount } = render(
      <SettingsDirtyContext value={{ registerDirtyState }}>
        <GeneralPanel t={t} />
      </SettingsDirtyContext>,
    );

    expect(holder.current?.isDirty).toBe(false);

    const input = document.getElementById('settings-github-token') as HTMLInputElement;
    expect(input).toHaveAttribute('autocomplete', 'new-password');
    expect(input).toHaveValue('ghp_existing_docker_token');

    // Simulating password manager autofill or pasting the currently saved token with whitespace
    fireEvent.change(input, { target: { value: '  ghp_existing_docker_token  ' } });
    await waitFor(() => {
      expect(holder.current?.isDirty).toBe(false);
    });

    // Entering a genuinely different token marks dirty
    fireEvent.change(input, { target: { value: 'ghp_brand_new_token' } });
    await waitFor(() => {
      expect(holder.current?.isDirty).toBe(true);
    });

    // Reverting to the stored token clears dirty
    fireEvent.change(input, { target: { value: 'ghp_existing_docker_token' } });
    await waitFor(() => {
      expect(holder.current?.isDirty).toBe(false);
    });

    // Saving a new token retains it in the input and remounting GeneralPanel displays it cleanly
    fireEvent.change(input, { target: { value: 'ghp_brand_new_token' } });
    await waitFor(() => {
      expect(holder.current?.isDirty).toBe(true);
    });

    await act(async () => {
      await holder.current?.onSave?.();
    });
    await waitFor(() => {
      expect(input).toHaveValue('ghp_brand_new_token');
      expect(holder.current?.isDirty).toBe(false);
    });

    unmount();
    expect(holder.current).toBeNull();

    render(
      <SettingsDirtyContext value={{ registerDirtyState }}>
        <GeneralPanel t={t} />
      </SettingsDirtyContext>,
    );
    const remountedInput = document.getElementById('settings-github-token') as HTMLInputElement;
    expect(remountedInput).toHaveValue('ghp_brand_new_token');
    expect(holder.current?.isDirty).toBe(false);
  });

  it('formats global quick search shortcut for macOS using detectDevicePlatformSync (userAgentData)', () => {
    mocks.desktopState.supported = true;
    mocks.desktopState.prefs.globalQuickSearchEnabled = true;
    mocks.desktopState.prefs.globalQuickSearchShortcut = 'CommandOrControl+Shift+K';

    const originalUserAgentData = (navigator as unknown as { userAgentData?: unknown })
      .userAgentData;
    Object.defineProperty(navigator, 'userAgentData', {
      value: { platform: 'macOS' },
      configurable: true,
    });

    try {
      render(<GeneralPanel t={t} />);
      const recorder = screen.getByTestId('global-quick-search-recorder');
      expect(recorder).toHaveTextContent('⌘ + ⇧ + K');
      expectLabelInAccessibleName(recorder, '⌘ + ⇧ + K');

      fireEvent.click(recorder);
      expect(recorder).toHaveAttribute('aria-pressed', 'true');
      expectLabelInAccessibleName(recorder);
    } finally {
      Object.defineProperty(navigator, 'userAgentData', {
        value: originalUserAgentData,
        configurable: true,
      });
    }
  });

  it('hides clipboard focus switch and Bookmarklet wizard on web, and renders both in desktop mode', async () => {
    mocks.desktopState.supported = false;
    const { rerender } = render(<GeneralPanel t={t} />);
    expect(screen.queryByTestId('bookmarklet-wizard-card')).toBeNull();
    expect(
      screen.queryByRole('switch', { name: t('generalPanel.clipboard-focus-detect') }),
    ).toBeNull();

    mocks.desktopState.supported = true;
    mocks.desktopState.prefs.clipboardFocusDetectEnabled = false;
    rerender(<GeneralPanel t={t} />);

    const clipboardSwitch = screen.getByRole('switch', {
      name: t('generalPanel.clipboard-focus-detect'),
    });
    expect(clipboardSwitch).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(clipboardSwitch);
    expect(mocks.toggleClipboardFocusDetect).toHaveBeenCalledWith(true);

    expect(screen.getByTestId('bookmarklet-wizard-card')).toBeInTheDocument();
    const autoLink = screen.getByTestId('bookmarklet-link-auto');
    expect(autoLink).toHaveAttribute('draggable', 'true');
    expect(autoLink.getAttribute('href')).toMatch(/^javascript:/);

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    fireEvent.click(screen.getByTestId('bookmarklet-link-watch-release'));
    fireEvent.click(screen.getByTestId('bookmarklet-copy-script'));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0][0]).toContain('github-stars-manager://watch-release?url=');
  });
});

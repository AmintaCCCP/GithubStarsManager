import { useState, useSyncExternalStore } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GeneralPanel } from './GeneralPanel';
import { SettingsDirtyContext, type SettingsDirtyRegistration } from './SettingsDirtyContext';
import { makeT } from '../../i18n/useT';

const mocks = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let version = 0;
  return {
    updateToken: vi.fn(),
    setAutoUpdateCheckEnabled: vi.fn(),
    tokenInput: '',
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
  };
});

vi.mock('../../store/useAppStore', () => ({
  useAppStore: (selector?: (state: unknown) => unknown) => {
    useSyncExternalStore(mocks.subscribe, mocks.getVersion, mocks.getVersion);
    const state = {
      language: 'en',
      user: { login: 'octocat', avatar_url: '', name: 'Octocat' },
      githubToken: mocks.storedGitHubToken,
      autoUpdateCheckEnabled: true,
      setAutoUpdateCheckEnabled: mocks.setAutoUpdateCheckEnabled,
    };
    return selector ? selector(state) : state;
  },
}));

vi.mock('../../features/settings/hooks/useDesktopActions', () => ({
  useDesktopActions: () => ({
    isDesktop: false,
    closeToTray: false,
    setCloseToTray: vi.fn(),
    autoLaunch: false,
    setAutoLaunch: vi.fn(),
  }),
}));

vi.mock('../../features/settings/hooks/useGitHubTokenActions', () => ({
  useGitHubTokenActions: () => {
    const [tokenInput, setTokenInput] = useState(
      () => mocks.tokenInput || (mocks.storedGitHubToken ?? '').trim(),
    );
    return {
      tokenInput,
      setTokenInput,
      isSaving: false,
      updateToken: async () => {
        const result = await mocks.updateToken(tokenInput);
        if (result?.ok) {
          const next = tokenInput.trim();
          mocks.setStoredGitHubToken(next);
          setTokenInput(next);
        }
        return result;
      },
    };
  },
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
    mocks.tokenInput = '';
    mocks.storedGitHubToken = null;
    mocks.updateToken.mockResolvedValue({ ok: true });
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

    await holder.current?.onSave?.();
    expect(mocks.updateToken).toHaveBeenCalledWith('ghp_draft_token_123');

    await waitFor(() => {
      expect(input).toHaveValue('ghp_draft_token_123');
      expect(holder.current?.isDirty).toBe(false);
    });

    fireEvent.change(input, { target: { value: 'ghp_another_draft' } });
    await waitFor(() => {
      expect(holder.current?.isDirty).toBe(true);
    });

    holder.current?.onDiscard?.();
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

    await holder.current?.onSave?.();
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
});

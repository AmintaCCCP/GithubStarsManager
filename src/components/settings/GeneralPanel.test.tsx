import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GeneralPanel } from './GeneralPanel';
import { SettingsDirtyContext, type SettingsDirtyRegistration } from './SettingsDirtyContext';
import { makeT } from '../../i18n/useT';

const mocks = vi.hoisted(() => ({
  updateToken: vi.fn(),
  setAutoUpdateCheckEnabled: vi.fn(),
  tokenInput: '',
  storedGitHubToken: null as string | null,
}));

vi.mock('../../store/useAppStore', () => ({
  useAppStore: (selector?: (state: unknown) => unknown) => {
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
    const [tokenInput, setTokenInput] = useState(mocks.tokenInput);
    return {
      tokenInput,
      setTokenInput,
      isUpdating: false,
      updateToken: async () => {
        const result = await mocks.updateToken(tokenInput);
        if (result?.ok) {
          setTokenInput('');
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

  it('provides a visibility toggle for the GitHub token PasswordInput', () => {
    render(<GeneralPanel t={t} />);

    const input = document.getElementById('settings-github-token') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input).toHaveAttribute('type', 'password');
    expect(input).toHaveAttribute('autocomplete', 'new-password');

    const toggle = screen.getByRole('button', { name: /Show|显示/ });
    fireEvent.click(toggle);
    expect(input).toHaveAttribute('type', 'text');
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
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
      expect(input).toHaveValue('');
      expect(holder.current?.isDirty).toBe(false);
    });

    fireEvent.change(input, { target: { value: 'ghp_another_draft' } });
    await waitFor(() => {
      expect(holder.current?.isDirty).toBe(true);
    });

    holder.current?.onDiscard?.();
    await waitFor(() => {
      expect(input).toHaveValue('');
      expect(holder.current?.isDirty).toBe(false);
    });
  });

  it('Issue #900: does not mark GeneralPanel dirty when input matches the already-stored GitHub token or after save and remount', async () => {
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

    // Simulating password manager autofill or pasting the currently saved token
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

    // Saving a new token and remounting GeneralPanel stays clean
    fireEvent.change(input, { target: { value: 'ghp_brand_new_token' } });
    await waitFor(() => {
      expect(holder.current?.isDirty).toBe(true);
    });

    await holder.current?.onSave?.();
    await waitFor(() => {
      expect(holder.current?.isDirty).toBe(false);
    });

    unmount();
    expect(holder.current).toBeNull();

    render(
      <SettingsDirtyContext value={{ registerDirtyState }}>
        <GeneralPanel t={t} />
      </SettingsDirtyContext>,
    );
    expect(holder.current?.isDirty).toBe(false);
  });
});

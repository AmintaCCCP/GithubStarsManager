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
}));

vi.mock('../../store/useAppStore', () => ({
  useAppStore: (selector?: (state: unknown) => unknown) => {
    const state = {
      language: 'en',
      user: { login: 'octocat', avatar_url: '', name: 'Octocat' },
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
      updateToken: () => mocks.updateToken(tokenInput),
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
    mocks.updateToken.mockResolvedValue({ ok: true });
  });

  it('provides a visibility toggle for the GitHub token PasswordInput', () => {
    render(<GeneralPanel t={t} />);

    const input = document.getElementById('settings-github-token') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input).toHaveAttribute('type', 'password');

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
      <SettingsDirtyContext.Provider value={{ registerDirtyState }}>
        <GeneralPanel t={t} />
      </SettingsDirtyContext.Provider>,
    );

    expect(holder.current?.isDirty).toBe(false);

    const input = document.getElementById('settings-github-token') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'ghp_draft_token_123' } });

    await waitFor(() => {
      expect(holder.current?.isDirty).toBe(true);
    });

    await holder.current?.onSave?.();
    expect(mocks.updateToken).toHaveBeenCalledWith('ghp_draft_token_123');

    holder.current?.onDiscard?.();
    await waitFor(() => {
      expect(input).toHaveValue('');
      expect(holder.current?.isDirty).toBe(false);
    });
  });
});

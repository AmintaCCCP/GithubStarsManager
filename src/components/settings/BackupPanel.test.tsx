import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeT } from '../../i18n/useT';
import type { WebDAVConfig } from '../../types';
import { BackupPanel } from './BackupPanel';

const mocks = vi.hoisted(() => ({
  useAppStore: vi.fn(),
  useBackupActions: vi.fn(),
  navigateToSettingsTab: vi.fn(),
}));

vi.mock('../../store/useAppStore', () => ({
  useAppStore: mocks.useAppStore,
}));

vi.mock('../../features/settings/hooks/useBackupActions', () => ({
  useBackupActions: mocks.useBackupActions,
}));

vi.mock('../../utils/settingsNavigation', () => ({
  navigateToSettingsTab: mocks.navigateToSettingsTab,
}));

const activeWebDAV: WebDAVConfig = {
  id: 'webdav-1',
  name: 'My WebDAV',
  url: 'https://dav.example.com',
  username: 'alice',
  password: 'secret',
  path: '/stars',
  isActive: true,
};

describe('BackupPanel', () => {
  const t = makeT('en', 'app');
  let storeState: {
    lastBackup: string | null;
    includeKeysInBackup: boolean;
    setIncludeKeysInBackup: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    storeState = {
      lastBackup: null,
      includeKeysInBackup: false,
      setIncludeKeysInBackup: vi.fn(),
    };
    mocks.useAppStore.mockImplementation((selector?: (state: typeof storeState) => unknown) => (
      selector ? selector(storeState) : storeState
    ));
  });

  it('shows a Configure WebDAV action button in the warning notice and disables IncludeKeysToggle when WebDAV is inactive', () => {
    mocks.useBackupActions.mockReturnValue({
      activeConfig: undefined,
      isBackingUp: false,
      isRestoring: false,
      backup: vi.fn(),
      restore: vi.fn(),
    });

    render(<BackupPanel t={t} />);

    const configureButton = screen.getByRole('button', { name: 'Configure WebDAV' });
    expect(configureButton).toBeInTheDocument();
    fireEvent.click(configureButton);
    expect(mocks.navigateToSettingsTab).toHaveBeenCalledWith('webdav');

    const includeKeysSwitch = screen.getByRole('switch', { name: 'Include keys in backup/export' });
    expect(includeKeysSwitch).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Start Backup' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Start Restore' })).toBeDisabled();
  });

  it('hides the warning notice and enables IncludeKeysToggle when WebDAV is active', () => {
    mocks.useBackupActions.mockReturnValue({
      activeConfig: activeWebDAV,
      isBackingUp: false,
      isRestoring: false,
      backup: vi.fn(),
      restore: vi.fn(),
    });

    render(<BackupPanel t={t} />);

    expect(screen.queryByRole('button', { name: 'Configure WebDAV' })).not.toBeInTheDocument();
    const includeKeysSwitch = screen.getByRole('switch', { name: 'Include keys in backup/export' });
    expect(includeKeysSwitch).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Start Backup' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Start Restore' })).toBeEnabled();
  });
});

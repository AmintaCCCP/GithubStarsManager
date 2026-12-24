import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BackupPanel } from './BackupPanel';
import { useAppStore } from '../../store/useAppStore';
import { formatDate } from '../../i18n/format';
import { makeT } from '../../i18n/useT';
import type { WebDAVConfig } from '../../types';
import type { BackupSnapshot } from '../../features/settings/application/backupSnapshots';

vi.mock('../../store/useAppStore', async (importOriginal) => importOriginal());

const mocks = vi.hoisted(() => ({
  useBackupActions: vi.fn(),
  backup: vi.fn(),
  listSnapshots: vi.fn(),
  restoreSnapshot: vi.fn(),
  navigateToSettingsTab: vi.fn(),
}));

vi.mock('../../features/settings/hooks/useBackupActions', () => ({
  useBackupActions: mocks.useBackupActions,
}));

vi.mock('../../utils/settingsNavigation', () => ({
  navigateToSettingsTab: mocks.navigateToSettingsTab,
}));

const activeWebDAV: WebDAVConfig = {
  id: 'dav-1',
  name: 'NAS',
  url: 'https://dav.example.com',
  username: 'alice',
  password: 'secret',
  path: '/backup',
  isActive: true,
};

const sampleSnapshots: BackupSnapshot[] = [
  {
    filename: 'github-stars-backup-2026-12-20T09-42-10Z.json',
    timestampMs: Date.parse('2026-12-20T09:42:10Z'),
    isDateOnly: false,
    size: 428 * 1024,
  },
  {
    filename: 'github-stars-backup-2026-12-20T08-15-04Z.json',
    timestampMs: Date.parse('2026-12-20T08:15:04Z'),
    isDateOnly: false,
    size: null,
  },
  {
    filename: 'github-stars-backup-2026-12-18.json',
    timestampMs: Date.UTC(2026, 11, 18),
    isDateOnly: true,
    size: 409 * 1024,
  },
];

describe('BackupPanel', () => {
  const t = makeT('en', 'app');

  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.setState({
      language: 'en',
      lastBackup: '2026-12-20T09:42:10.000Z',
      includeKeysInBackup: false,
    });
    mocks.listSnapshots.mockResolvedValue(sampleSnapshots);
    mocks.restoreSnapshot.mockResolvedValue(true);
    mocks.useBackupActions.mockReturnValue({
      activeConfig: activeWebDAV,
      isBackingUp: false,
      isLoadingSnapshots: false,
      isRestoring: false,
      backup: mocks.backup,
      listSnapshots: mocks.listSnapshots,
      restoreSnapshot: mocks.restoreSnapshot,
    });
  });

  it('shows a Configure WebDAV action button in the warning notice and keeps the single IncludeKeysToggle enabled for local JSON export when WebDAV is inactive', () => {
    mocks.useBackupActions.mockReturnValue({
      activeConfig: undefined,
      isBackingUp: false,
      isLoadingSnapshots: false,
      isRestoring: false,
      backup: mocks.backup,
      listSnapshots: mocks.listSnapshots,
      restoreSnapshot: mocks.restoreSnapshot,
    });

    render(<BackupPanel t={t} />);

    const configureButton = screen.getByRole('button', { name: 'Configure WebDAV' });
    expect(configureButton).toBeInTheDocument();
    fireEvent.click(configureButton);
    expect(mocks.navigateToSettingsTab).toHaveBeenCalledWith('webdav');

    const includeKeysSwitches = screen.getAllByRole('switch', {
      name: 'Include keys in backup/export',
    });
    expect(includeKeysSwitches).toHaveLength(1);
    expect(includeKeysSwitches[0]).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Start Backup' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Start Restore' })).toBeDisabled();
  });

  it('hides the warning notice and enables IncludeKeysToggle when WebDAV is active', () => {
    render(<BackupPanel t={t} />);

    expect(screen.queryByRole('button', { name: 'Configure WebDAV' })).not.toBeInTheDocument();
    const includeKeysSwitch = screen.getByRole('switch', { name: 'Include keys in backup/export' });
    expect(includeKeysSwitch).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Start Backup' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Start Restore' })).toBeEnabled();
  });

  it('formats lastBackup using the active app locale and updates when language changes', () => {
    render(<BackupPanel t={t} />);

    const expectedEn = formatDate(new Date('2026-12-20T09:42:10.000Z'), 'en', {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
    expect(screen.getByText(expectedEn)).toBeInTheDocument();

    act(() => {
      useAppStore.setState({ language: 'zh' });
    });

    const expectedZh = formatDate(new Date('2026-12-20T09:42:10.000Z'), 'zh', {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
    expect(screen.getByText(expectedZh)).toBeInTheDocument();
  });

  it('opens the snapshot picker modal, hides unknown sizes, and restores the chosen non-latest snapshot', async () => {
    const user = userEvent.setup();
    render(<BackupPanel t={t} />);

    await user.click(screen.getByRole('button', { name: 'Start Restore' }));

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('428.0 KB')).toBeInTheDocument();
    expect(screen.getByText('409.0 KB')).toBeInTheDocument();
    expect(screen.queryByText('—')).not.toBeInTheDocument();

    // Select the second (non-latest) snapshot
    await user.click(screen.getByText('github-stars-backup-2026-12-20T08-15-04Z.json'));
    await user.click(screen.getByRole('button', { name: 'Restore Selected' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mocks.restoreSnapshot).toHaveBeenCalledTimes(1);
    expect(mocks.restoreSnapshot.mock.calls[0][0]).toEqual(sampleSnapshots[1]);
  });

  it('cancels the modal without invoking restoreSnapshot and returns focus to Start Restore', async () => {
    const user = userEvent.setup();
    render(<BackupPanel t={t} />);

    const startRestoreBtn = screen.getByRole('button', { name: 'Start Restore' });
    await user.click(startRestoreBtn);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mocks.restoreSnapshot).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(startRestoreBtn);
  });

  it('discards stale listSnapshots results when activeConfig changes while loading', async () => {
    let resolveList!: (value: BackupSnapshot[] | null) => void;
    mocks.listSnapshots.mockImplementation(
      () =>
        new Promise<BackupSnapshot[] | null>((resolve) => {
          resolveList = resolve;
        }),
    );

    const user = userEvent.setup();
    const { rerender } = render(<BackupPanel t={t} />);

    await user.click(screen.getByRole('button', { name: 'Start Restore' }));
    expect(mocks.listSnapshots).toHaveBeenCalledTimes(1);

    mocks.useBackupActions.mockReturnValue({
      activeConfig: { ...activeWebDAV, id: 'dav-2', name: 'Other NAS' },
      isBackingUp: false,
      isLoadingSnapshots: false,
      isRestoring: false,
      backup: mocks.backup,
      listSnapshots: mocks.listSnapshots,
      restoreSnapshot: mocks.restoreSnapshot,
    });
    rerender(<BackupPanel t={t} />);

    await act(async () => {
      resolveList(sampleSnapshots);
    });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes the snapshot picker modal if activeConfig changes while it is open', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<BackupPanel t={t} />);

    await user.click(screen.getByRole('button', { name: 'Start Restore' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();

    mocks.useBackupActions.mockReturnValue({
      activeConfig: { ...activeWebDAV, id: 'dav-2', name: 'Other NAS' },
      isBackingUp: false,
      isLoadingSnapshots: false,
      isRestoring: false,
      backup: mocks.backup,
      listSnapshots: mocks.listSnapshots,
      restoreSnapshot: mocks.restoreSnapshot,
    });
    rerender(<BackupPanel t={t} />);

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('sets aria-busy on Start Restore while loading snapshots or restoring', () => {
    mocks.useBackupActions.mockReturnValue({
      activeConfig: activeWebDAV,
      isBackingUp: false,
      isLoadingSnapshots: true,
      isRestoring: false,
      backup: mocks.backup,
      listSnapshots: mocks.listSnapshots,
      restoreSnapshot: mocks.restoreSnapshot,
    });

    render(<BackupPanel t={t} />);
    const button = screen.getByRole('button', { name: 'Loading snapshots…' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
  });
});

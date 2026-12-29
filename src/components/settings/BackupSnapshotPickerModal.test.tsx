import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BackupSnapshotPickerModal } from './BackupSnapshotPickerModal';
import { makeT } from '../../i18n/useT';
import type { BackupSnapshot } from '../../features/settings/application/backupSnapshots';
import type {
  InspectSnapshotOptions,
  SnapshotInspectionResult,
} from '../../features/settings/hooks/useBackupActions';

const t = makeT('en', 'settings');

const SNAPSHOT_A: BackupSnapshot = {
  filename: 'github-stars-backup-2026-12-20T09-42-10Z.json',
  timestampMs: Date.parse('2026-12-20T09:42:10Z'),
  isDateOnly: false,
  size: 428 * 1024,
};

const SNAPSHOT_B: BackupSnapshot = {
  filename: 'github-stars-backup-2026-12-19T08-15-04Z.json',
  timestampMs: Date.parse('2026-12-19T08:15:04Z'),
  isDateOnly: false,
  size: 401 * 1024,
};

const VALID_RESULT: Extract<SnapshotInspectionResult, { status: 'ready' }> = {
  status: 'ready',
  cached: true,
  summary: {
    version: '2.0',
    isV2: true,
    exportedAt: '2026-12-20T09:42:10.000Z',
    repositoryCount: 120,
    releaseCount: 45,
    customCategoryCount: 8,
    aiConfigCount: 2,
    webdavConfigCount: 1,
    assetFilterCount: 0,
    subscriptionChannelCount: 0,
    includeKeysInBackup: false,
    hasUiPreferences: true,
    hasReleaseState: true,
  },
};

describe('BackupSnapshotPickerModal', () => {
  it('disables restore while snapshot validation is still in progress', async () => {
    let resolveInspection!: (result: SnapshotInspectionResult) => void;
    const onInspectSnapshot = vi.fn(
      () =>
        new Promise<SnapshotInspectionResult>((resolve) => {
          resolveInspection = resolve;
        }),
    );

    render(
      <BackupSnapshotPickerModal
        open={true}
        snapshots={[SNAPSHOT_A]}
        selectedFilename={SNAPSHOT_A.filename}
        language="en"
        isRestoring={false}
        t={t}
        onSelectFilename={vi.fn()}
        onOpenChange={vi.fn()}
        onInspectSnapshot={onInspectSnapshot}
        onConfirmRestore={vi.fn()}
      />,
    );

    const restoreBtn = screen.getByRole('button', {
      name: t('backupPanel.restore-selected'),
    });
    expect(restoreBtn).toBeDisabled();

    resolveInspection(VALID_RESULT);
    await waitFor(() => {
      expect(restoreBtn).toBeEnabled();
    });
  });

  it('aborts the previous inspection AbortSignal when rapidly switching snapshots', async () => {
    const capturedSignals: Array<AbortSignal | undefined> = [];
    const onInspectSnapshot = vi.fn(
      (_snapshot: BackupSnapshot, options?: InspectSnapshotOptions) => {
        capturedSignals.push(options?.signal);
        return new Promise<SnapshotInspectionResult>((resolve) => {
          if (capturedSignals.length === 2) {
            resolve(VALID_RESULT);
          }
        });
      },
    );

    const { rerender } = render(
      <BackupSnapshotPickerModal
        open={true}
        snapshots={[SNAPSHOT_A, SNAPSHOT_B]}
        selectedFilename={SNAPSHOT_A.filename}
        language="en"
        isRestoring={false}
        t={t}
        onSelectFilename={vi.fn()}
        onOpenChange={vi.fn()}
        onInspectSnapshot={onInspectSnapshot}
        onConfirmRestore={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(capturedSignals).toHaveLength(1);
    });
    expect(capturedSignals[0]?.aborted).toBe(false);

    rerender(
      <BackupSnapshotPickerModal
        open={true}
        snapshots={[SNAPSHOT_A, SNAPSHOT_B]}
        selectedFilename={SNAPSHOT_B.filename}
        language="en"
        isRestoring={false}
        t={t}
        onSelectFilename={vi.fn()}
        onOpenChange={vi.fn()}
        onInspectSnapshot={onInspectSnapshot}
        onConfirmRestore={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(capturedSignals).toHaveLength(2);
    });
    expect(capturedSignals[0]?.aborted).toBe(true);
    expect(capturedSignals[1]?.aborted).toBe(false);
  });

  it('disables the restore button with an inline caption when snapshot structure is invalid and recovers on Reload', async () => {
    const onInspectSnapshot = vi
      .fn<
        (
          snapshot: BackupSnapshot,
          options?: InspectSnapshotOptions,
        ) => Promise<SnapshotInspectionResult>
      >()
      .mockResolvedValueOnce({
        status: 'error',
        errorCode: 'invalid_structure',
        message: 'Backup payload is missing required fields',
        blocksRestore: true,
      })
      .mockResolvedValue({
        ...VALID_RESULT,
        cached: true,
      });

    const onConfirmRestore = vi.fn();

    render(
      <BackupSnapshotPickerModal
        open={true}
        snapshots={[SNAPSHOT_A]}
        selectedFilename={SNAPSHOT_A.filename}
        language="en"
        isRestoring={false}
        t={t}
        onSelectFilename={vi.fn()}
        onOpenChange={vi.fn()}
        onInspectSnapshot={onInspectSnapshot}
        onConfirmRestore={onConfirmRestore}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByText(t('settings:backupPanel.snapshot-error-invalid-structure-title')),
      ).toBeInTheDocument();
    });

    const restoreBtn = screen.getByRole('button', {
      name: t('backupPanel.restore-selected'),
    });
    expect(restoreBtn).toBeDisabled();
    expect(
      screen.getByText(t('settings:backupPanel.snapshot-invalid-cannot-restore')),
    ).toBeInTheDocument();

    // Click Reload button to re-fetch with forceRefresh: true
    const reloadBtn = screen.getByRole('button', {
      name: t('settings:backupPanel.snapshot-reload-button'),
    });
    fireEvent.click(reloadBtn);

    await waitFor(() => {
      expect(onInspectSnapshot).toHaveBeenCalledTimes(2);
      expect(onInspectSnapshot.mock.calls[1][1]?.forceRefresh).toBe(true);
      expect(restoreBtn).toBeEnabled();
    });

    expect(screen.getByText(t('settings:backupPanel.snapshot-verified-badge'))).toBeInTheDocument();
    expect(screen.getByText(t('settings:backupPanel.snapshot-cached-hint'))).toBeInTheDocument();
  });

  it('keeps restore button enabled on transient network errors while showing diagnostic card', async () => {
    const onInspectSnapshot = vi.fn().mockResolvedValue({
      status: 'error',
      errorCode: 'network',
      message: 'Failed to fetch',
      blocksRestore: false,
    } satisfies SnapshotInspectionResult);

    render(
      <BackupSnapshotPickerModal
        open={true}
        snapshots={[SNAPSHOT_A]}
        selectedFilename={SNAPSHOT_A.filename}
        language="en"
        isRestoring={false}
        t={t}
        onSelectFilename={vi.fn()}
        onOpenChange={vi.fn()}
        onInspectSnapshot={onInspectSnapshot}
        onConfirmRestore={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByText(t('settings:backupPanel.snapshot-error-network-title')),
      ).toBeInTheDocument();
    });

    const restoreBtn = screen.getByRole('button', {
      name: t('backupPanel.restore-selected'),
    });
    expect(restoreBtn).toBeEnabled();

    // Error is announced solely via existing role="alert" card, not duplicated in polite LiveStatusRegion
    const politeRegion = document.querySelector<HTMLElement>('[aria-live="polite"]')!;
    expect(politeRegion).toBeInTheDocument();
    expect(politeRegion).not.toHaveAttribute('role');
    await waitFor(() => {
      expect(politeRegion).toBeEmptyDOMElement();
    });
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  it('politely announces snapshot preview loading and ready states via LiveStatusRegion', async () => {
    let resolveInspect!: (value: SnapshotInspectionResult) => void;
    const onInspectSnapshot = vi.fn(
      () =>
        new Promise<SnapshotInspectionResult>((resolve) => {
          resolveInspect = resolve;
        }),
    );

    render(
      <BackupSnapshotPickerModal
        open={true}
        snapshots={[SNAPSHOT_A]}
        selectedFilename={SNAPSHOT_A.filename}
        language="en"
        isRestoring={false}
        t={t}
        onSelectFilename={vi.fn()}
        onOpenChange={vi.fn()}
        onInspectSnapshot={onInspectSnapshot}
        onConfirmRestore={vi.fn()}
      />,
    );

    const politeRegion = document.querySelector<HTMLElement>('[aria-live="polite"]')!;
    expect(politeRegion).toBeInTheDocument();
    expect(politeRegion).not.toHaveAttribute('role');
    expect(politeRegion).toHaveTextContent(t('settings:backupPanel.snapshot-preview-loading'));

    resolveInspect({
      status: 'ready',
      cached: false,
      summary: {
        version: '2.0',
        isV2: true,
        exportedAt: '2026-12-28T00:00:00.000Z',
        repositoryCount: 12,
        releaseCount: 4,
        customCategoryCount: 2,
        aiConfigCount: 1,
        webdavConfigCount: 1,
        subscriptionChannelCount: 0,
        assetFilterCount: 0,
        hasUiPreferences: true,
        hasReleaseState: true,
        includeKeysInBackup: false,
      },
    });

    await waitFor(() => {
      expect(politeRegion).toHaveTextContent(
        `${t('settings:backupPanel.snapshot-preview-title')} v2.0`,
      );
    });
  });
});

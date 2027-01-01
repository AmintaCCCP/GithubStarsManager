import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ForkBatchSyncModal } from './ForkBatchSyncModal';
import { useAppStore } from '../store/useAppStore';
import { changeAppLanguage } from '../i18n';

vi.mock('../store/useAppStore', async (importOriginal) => importOriginal());

describe('ForkBatchSyncModal plain-language copy and collapsible disclosure', () => {
  beforeEach(async () => {
    useAppStore.setState({ language: 'en' });
    await changeAppLanguage('en');
  });

  it('uses plain-language copy inline and hides Git fast-forward / merge-upstream details behind a collapsed disclosure', () => {
    render(
      <ForkBatchSyncModal
        isOpen
        onClose={vi.fn()}
        candidates={[]}
        excludedCount={2}
        batchSyncState={{
          isRunning: false,
          isCancelled: false,
          totalCount: 0,
          completedCount: 0,
          items: [],
        }}
        onStartBatchSync={vi.fn()}
        onCancelBatchSync={vi.fn()}
      />,
    );

    // Plain-language primary copy (no fast-forwardable / merge-upstream inline)
    expect(
      screen.getByText(
        /Only forks that are behind upstream with no conflicting local commits are listed/i,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/No forks are eligible for safe batch sync right now/i),
    ).toBeInTheDocument();

    // Technical explanation is collapsed by default
    const disclosureButton = screen.getByRole('button', { name: 'How safe sync works' });
    expect(disclosureButton).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(/merge-upstream/i)).not.toBeInTheDocument();

    // Expanding reveals the technical explanation
    fireEvent.click(disclosureButton);
    expect(disclosureButton).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/merge-upstream/i)).toBeInTheDocument();
  });

  it('locks dismissal while batch sync is running, keeps explicit cancel active, and restores close when finished', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onCancelBatchSync = vi.fn();

    const runningState = {
      isRunning: true,
      isCancelled: false,
      totalCount: 2,
      completedCount: 1,
      items: [
        {
          forkId: 1,
          fullName: 'user/repo-a',
          branch: 'main',
          status: 'syncing' as const,
        },
      ],
    };

    const { rerender } = render(
      <ForkBatchSyncModal
        isOpen
        onClose={onClose}
        candidates={[]}
        excludedCount={0}
        batchSyncState={runningState}
        onStartBatchSync={vi.fn()}
        onCancelBatchSync={onCancelBatchSync}
      />,
    );

    // Close button hidden and Escape blocked while running
    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();

    // Explicit cancel button remains clickable
    const cancelSyncButton = screen.getByRole('button', { name: /cancel/i });
    await user.click(cancelSyncButton);
    expect(onCancelBatchSync).toHaveBeenCalledTimes(1);

    // Once finished, close button reappears and Escape closes the modal
    rerender(
      <ForkBatchSyncModal
        isOpen
        onClose={onClose}
        candidates={[]}
        excludedCount={0}
        batchSyncState={{
          ...runningState,
          isRunning: false,
          completedCount: 2,
          items: [
            {
              forkId: 1,
              fullName: 'user/repo-a',
              branch: 'main',
              status: 'updated',
            },
          ],
        }}
        onStartBatchSync={vi.fn()}
        onCancelBatchSync={onCancelBatchSync}
      />,
    );

    expect(screen.getAllByRole('button', { name: 'Close' }).length).toBeGreaterThanOrEqual(2);
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('provides a Cloud Scheduled Sync entry button that opens ForkCloudSyncModal', () => {
    render(
      <ForkBatchSyncModal
        isOpen
        onClose={vi.fn()}
        candidates={[]}
        excludedCount={0}
        batchSyncState={{
          isRunning: false,
          isCancelled: false,
          totalCount: 0,
          completedCount: 0,
          items: [],
        }}
        onStartBatchSync={vi.fn()}
        onCancelBatchSync={vi.fn()}
      />,
    );

    const cloudSyncBtn = screen.getByTestId('batch-sync-cloud-sync-btn');
    expect(cloudSyncBtn).toBeInTheDocument();
    fireEvent.click(cloudSyncBtn);
    expect(screen.getByTestId('fork-cloud-sync-modal')).toBeInTheDocument();
  });
});

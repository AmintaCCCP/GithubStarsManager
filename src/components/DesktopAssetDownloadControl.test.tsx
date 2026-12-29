import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  DesktopAssetChecksumBadge,
  DesktopAssetDownloadControl,
} from './DesktopAssetDownloadControl';
import type { DesktopDownloadTask } from '../hooks/useReleaseArtifactActions';

vi.mock('../i18n/useT', () => ({
  useT: () => (key: string, params?: Record<string, string | number>) => {
    if (params) {
      return `${key}:${JSON.stringify(params)}`;
    }
    return key;
  },
}));

const HASH_OK = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
const HASH_BAD = '0000000000000000000000000000000000000000000000000000000000000000';

function makeTask(overrides: Partial<DesktopDownloadTask>): DesktopDownloadTask {
  return {
    id: 'task-1',
    key: 'key-1',
    url: 'https://github.com/owner/repo/releases/download/v1.0.0/app.dmg',
    fileName: 'app.dmg',
    filePath: '/tmp/app.dmg',
    repoFullName: 'owner/repo',
    tagName: 'v1.0.0',
    status: 'downloading',
    receivedBytes: 500,
    totalBytes: 1000,
    speedBytesPerSec: 250,
    sha256: null,
    expectedSha256: null,
    checksumStatus: 'unverified',
    error: null,
    startedAt: 1,
    updatedAt: 2,
    ...overrides,
  };
}

describe('DesktopAssetDownloadControl', () => {
  it('separates read-only progress indicator from explicit cancel button while downloading', () => {
    const onCancel = vi.fn();
    render(
      <DesktopAssetDownloadControl
        task={makeTask({ status: 'downloading', receivedBytes: 500, totalBytes: 1000 })}
        onCancel={onCancel}
        onRetry={vi.fn()}
        onReveal={vi.fn()}
        onRedownload={vi.fn()}
        idleSlot={<button type="button">Download</button>}
      />,
    );

    const progress = screen.getByText('50%');
    fireEvent.click(progress);
    expect(onCancel).not.toHaveBeenCalled();
    expect(screen.getByRole('progressbar', { name: 'app.dmg' })).toHaveAttribute(
      'aria-valuenow',
      '50',
    );

    const cancelBtn = screen.getByRole('button', { name: 'desktopDownloads.cancel' });
    fireEvent.click(cancelBtn);
    expect(onCancel).toHaveBeenCalledWith('task-1');
  });

  it('shows both Show in folder and Re-download buttons when completed', () => {
    const onReveal = vi.fn();
    const onRedownload = vi.fn();
    render(
      <DesktopAssetDownloadControl
        task={makeTask({ status: 'completed', sha256: HASH_OK, checksumStatus: 'verified' })}
        onCancel={vi.fn()}
        onRetry={vi.fn()}
        onReveal={onReveal}
        onRedownload={onRedownload}
        idleSlot={<button type="button">Download</button>}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /desktopDownloads\.reveal-in-folder/ }));
    expect(onReveal).toHaveBeenCalledWith('task-1');

    fireEvent.click(screen.getByRole('button', { name: 'desktopDownloads.redownload' }));
    expect(onRedownload).toHaveBeenCalledTimes(1);
  });

  it('shows error message and Retry button on failed/mismatch state', () => {
    const onRetry = vi.fn();
    render(
      <DesktopAssetDownloadControl
        task={makeTask({
          status: 'failed',
          checksumStatus: 'mismatch',
          expectedSha256: HASH_OK,
          sha256: HASH_BAD,
          error: 'SHA-256 mismatch',
        })}
        onCancel={vi.fn()}
        onRetry={onRetry}
        onReveal={vi.fn()}
        onRedownload={vi.fn()}
        idleSlot={<button type="button">Download</button>}
      />,
    );

    expect(screen.getByText('desktopDownloads.checksum-mismatch')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /desktopDownloads\.retry/ }));
    expect(onRetry).toHaveBeenCalledWith('task-1');
  });

  it('renders verified and mismatch checksum badges with copy support', () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });

    const { rerender } = render(
      <DesktopAssetChecksumBadge
        task={makeTask({
          status: 'completed',
          checksumStatus: 'verified',
          sha256: HASH_OK,
          expectedSha256: HASH_OK,
        })}
      />,
    );

    expect(screen.getByText('desktopDownloads.checksum-verified')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'desktopDownloads.copy-sha256' }));
    expect(writeText).toHaveBeenCalledWith(HASH_OK);

    rerender(
      <DesktopAssetChecksumBadge
        task={makeTask({
          status: 'failed',
          checksumStatus: 'mismatch',
          sha256: HASH_BAD,
          expectedSha256: HASH_OK,
        })}
      />,
    );
    expect(screen.getByText('desktopDownloads.checksum-mismatch')).toBeTruthy();
    expect(screen.getByText(/desktopDownloads\.checksum-diff/)).toBeTruthy();
  });

  it('does not report a completed download as verified when checksumStatus is absent', () => {
    render(
      <DesktopAssetChecksumBadge
        task={makeTask({
          status: 'completed',
          checksumStatus: undefined,
          sha256: HASH_OK,
          expectedSha256: HASH_OK,
        })}
      />,
    );

    expect(screen.queryByTestId('checksum-badge-verified')).toBeNull();
    expect(screen.getByTestId('checksum-badge-unverified')).toBeTruthy();
  });

  it('renders preparing indicator when isPreparing is true', () => {
    render(
      <DesktopAssetDownloadControl
        task={undefined}
        isPreparing
        onCancel={vi.fn()}
        onRetry={vi.fn()}
        onReveal={vi.fn()}
        onRedownload={vi.fn()}
        idleSlot={<button type="button">Download</button>}
      />,
    );

    expect(screen.getByTestId('desktop-download-preparing-group')).toBeTruthy();
    expect(screen.getByText('desktopDownloads.preparing')).toBeTruthy();
  });

  it('renders fetch_failed checksum badge and announces clipboard copy failure', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('Clipboard denied'));
    Object.assign(navigator, { clipboard: { writeText } });

    render(
      <DesktopAssetChecksumBadge
        task={makeTask({
          status: 'completed',
          checksumStatus: 'fetch_failed',
          sha256: HASH_OK,
          expectedSha256: null,
        })}
      />,
    );

    expect(screen.getByTestId('checksum-badge-fetch-failed')).toBeTruthy();
    const copyBtn = screen.getByRole('button', { name: 'desktopDownloads.copy-sha256' });
    expect(copyBtn).toHaveClass('focus-visible:ring-2');
    fireEvent.click(copyBtn);

    expect(await screen.findByText('desktopDownloads.checksum-copy-failed')).toBeTruthy();
  });

  it('localizes structured errorCode on failed task', () => {
    render(
      <DesktopAssetDownloadControl
        task={makeTask({
          status: 'failed',
          errorCode: 'DISK_FULL',
          error: 'ENOSPC raw message',
        })}
        onCancel={vi.fn()}
        onRetry={vi.fn()}
        onReveal={vi.fn()}
        onRedownload={vi.fn()}
        idleSlot={<button type="button">Download</button>}
      />,
    );

    expect(screen.getByText('desktopDownloads.error-disk-full')).toBeTruthy();
  });

  it('exposes skip-checksum and cancel buttons while preparing', () => {
    const onSkipChecksum = vi.fn();
    const onCancelPreparing = vi.fn();
    render(
      <DesktopAssetDownloadControl
        task={undefined}
        isPreparing
        onSkipChecksum={onSkipChecksum}
        onCancelPreparing={onCancelPreparing}
        idleSlot={<button type="button">Download</button>}
      />,
    );

    fireEvent.click(screen.getByTestId('desktop-download-skip-checksum-btn'));
    expect(onSkipChecksum).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('desktop-download-cancel-preparing-btn'));
    expect(onCancelPreparing).toHaveBeenCalledTimes(1);
  });

  it('renders inline re-verify button on completed fetch_failed badge', () => {
    const onReverify = vi.fn();
    render(
      <DesktopAssetChecksumBadge
        task={makeTask({
          id: 'task-reverify',
          status: 'completed',
          checksumStatus: 'fetch_failed',
          sha256: HASH_OK,
          expectedSha256: null,
        })}
        onReverify={onReverify}
      />,
    );

    const reverifyBtn = screen.getByTestId('checksum-reverify-btn');
    fireEvent.click(reverifyBtn);
    expect(onReverify).toHaveBeenCalledWith('task-reverify');
  });
});

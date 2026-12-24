import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ForkBatchSyncModal } from './ForkBatchSyncModal';
import { useAppStore } from '../store/useAppStore';

vi.mock('../store/useAppStore', async (importOriginal) => importOriginal());

describe('ForkBatchSyncModal plain-language copy and collapsible disclosure', () => {
  beforeEach(() => {
    useAppStore.setState({ language: 'en' });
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
});

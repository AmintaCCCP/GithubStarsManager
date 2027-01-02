import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ForkHygieneCleanupModal } from './ForkHygieneCleanupModal';
import type { HygieneCleanupRunState } from '../features/forks/hooks/useForkTimelineActions';

const makeSummaryRunState = (
  overrides: Partial<HygieneCleanupRunState> = {},
): HygieneCleanupRunState => ({
  isRunning: false,
  isCancelled: false,
  mode: 'archive',
  totalCount: 3,
  completedCount: 3,
  items: [
    { forkId: 1, fullName: 'me/ok-fork', status: 'success' },
    {
      forkId: 2,
      fullName: 'me/failed-fork',
      status: 'failed',
      error: 'API error 422: Repository could not be archived because of a temporary lock',
    },
    { forkId: 3, fullName: 'me/cancelled-fork', status: 'cancelled' },
  ],
  ...overrides,
});

describe('ForkHygieneCleanupModal', () => {
  it('renders retry button in summary phase when failed or cancelled items exist and preserves mode', () => {
    const onStartCleanup = vi.fn();
    render(
      <ForkHygieneCleanupModal
        isOpen
        onClose={vi.fn()}
        candidates={[]}
        runState={makeSummaryRunState({ mode: 'delete' })}
        onStartCleanup={onStartCleanup}
        onCancelCleanup={vi.fn()}
      />,
    );

    const retryBtn = screen.getByTestId('fork-hygiene-retry-btn');
    expect(retryBtn).toBeInTheDocument();
    expect(retryBtn.textContent).toContain('2');

    fireEvent.click(retryBtn);
    expect(onStartCleanup).toHaveBeenCalledTimes(1);
    expect(onStartCleanup).toHaveBeenCalledWith([2, 3], 'delete');
  });

  it('hides retry button when all items succeed', () => {
    render(
      <ForkHygieneCleanupModal
        isOpen
        onClose={vi.fn()}
        candidates={[]}
        runState={makeSummaryRunState({
          totalCount: 1,
          completedCount: 1,
          items: [{ forkId: 1, fullName: 'me/ok-fork', status: 'success' }],
        })}
        onStartCleanup={vi.fn()}
        onCancelCleanup={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('fork-hygiene-retry-btn')).not.toBeInTheDocument();
  });

  it('wraps long error messages without single-line truncate, provides title, and toggles expand/collapse', () => {
    const longError =
      'GitHub API 403 Forbidden: Resource not accessible by personal access token. Please ensure delete_repo scope is enabled for this repository before retrying the cleanup operation.';

    render(
      <ForkHygieneCleanupModal
        isOpen
        onClose={vi.fn()}
        candidates={[]}
        runState={makeSummaryRunState({
          items: [
            {
              forkId: 2,
              fullName: 'me/failed-fork',
              status: 'failed',
              error: longError,
              permissionMissing: true,
            },
          ],
        })}
        onStartCleanup={vi.fn()}
        onCancelCleanup={vi.fn()}
      />,
    );

    const errorEl = screen.getByTestId('fork-hygiene-error-2');
    expect(errorEl).toHaveAttribute('title', longError);
    expect(errorEl.className).toContain('break-words');
    expect(errorEl.className).toContain('whitespace-pre-wrap');
    expect(errorEl.className).not.toContain('truncate');
    expect(errorEl.className).toContain('line-clamp-2');

    const toggleBtn = screen.getByTestId('fork-hygiene-error-toggle-2');
    fireEvent.click(toggleBtn);
    expect(errorEl.className).not.toContain('line-clamp-2');

    fireEvent.click(toggleBtn);
    expect(errorEl.className).toContain('line-clamp-2');
  });
});

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiBatchDraftItem, Category } from '../types';
import { AiBatchReviewSheet } from './AiBatchReviewSheet';
import { TooltipProvider } from './ui/tooltip';

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  retryAiBatchDrafts: vi.fn(),
  useAiBatchReview: vi.fn(),
  repositoriesJobRunning: false,
}));

vi.mock('../hooks/useDialog', () => ({
  useOptionalDialog: () => ({
    toast: mocks.toast,
  }),
}));

vi.mock('../hooks/aiAnalysisJobController', () => ({
  aiAnalysisJobController: {
    retryAiBatchDrafts: mocks.retryAiBatchDrafts,
  },
  useAIAnalysisJobs: () => ({
    repositories: {
      kind: 'repositories',
      originView: 'repositories',
      isRunning: mocks.repositoriesJobRunning,
      isPaused: false,
      progress: { current: 0, total: 0 },
      currentItemLabel: null,
    },
    discovery: {
      kind: 'discovery',
      originView: 'subscription',
      isRunning: false,
      isPaused: false,
      progress: { current: 0, total: 0 },
      currentItemLabel: null,
    },
    gists: {
      kind: 'gists',
      originView: 'gists',
      isRunning: false,
      isPaused: false,
      progress: { current: 0, total: 0 },
      currentItemLabel: null,
    },
  }),
}));

vi.mock('../features/repositories/hooks/useAiBatchReview', () => ({
  useAiBatchReview: () => mocks.useAiBatchReview(),
}));

const categories: Category[] = [
  { id: 'all', name: 'All', icon: 'folder', keywords: [] },
  { id: 'dev', name: 'DevTools', icon: 'wrench', keywords: ['cli'] },
];

function makeFailedDraft(repoId: number): AiBatchDraftItem {
  return {
    repoId,
    repoName: `repo-${repoId}`,
    repoFullName: `acme/repo-${repoId}`,
    oldCategory: undefined,
    oldTags: [],
    oldPlatforms: [],
    suggestedCategory: undefined,
    suggestedTags: [],
    suggestedPlatforms: [],
    selectedCategory: null,
    categoryChanged: false,
    categoryLocked: false,
    confidence: 'low',
    selected: false,
    failed: true,
    errorMessage: 'Network timeout',
    analyzedAt: '2026-12-27T00:00:00Z',
  };
}

describe('AiBatchReviewSheet retry toast interpolation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.repositoriesJobRunning = false;
    mocks.useAiBatchReview.mockReturnValue({
      drafts: [makeFailedDraft(101), makeFailedDraft(102)],
      isOpen: true,
      setOpen: vi.fn(),
      hasUndoAvailable: false,
      isApplying: false,
      updateDraft: vi.fn(),
      toggleAllDrafts: vi.fn(),
      applySelectedDrafts: vi.fn(),
      discardDrafts: vi.fn(),
      undoLatestBatch: vi.fn(),
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('interpolates {{success}} and {{failed}} counts in the retry completion toast', async () => {
    mocks.retryAiBatchDrafts.mockResolvedValue({
      retriedCount: 2,
      successCount: 1,
      failedCount: 1,
    });

    render(
      <TooltipProvider>
        <AiBatchReviewSheet allCategories={categories} />
      </TooltipProvider>,
    );

    const retryAllBtn = screen.getByRole('button', { name: /重试失败项|Retry failed/i });
    fireEvent.click(retryAllBtn);

    await waitFor(() => {
      expect(mocks.retryAiBatchDrafts).toHaveBeenCalledWith([101, 102], categories, mocks.toast);
      expect(mocks.toast).toHaveBeenCalledTimes(1);
    });

    const [message, toastType] = mocks.toast.mock.calls[0] as [string, string];
    expect(toastType).toBe('warning');
    expect(message).toContain('1');
    expect(message).toMatch(/成功 1 项.*失败 1 项|1 succeeded.*1 failed/);
    expect(message).not.toContain('{{');
  });

  it('uses success toast type with interpolated counts when all retried drafts succeed', async () => {
    mocks.retryAiBatchDrafts.mockResolvedValue({
      retriedCount: 1,
      successCount: 1,
      failedCount: 0,
    });

    render(
      <TooltipProvider>
        <AiBatchReviewSheet allCategories={categories} />
      </TooltipProvider>,
    );

    const singleRetryBtns = screen.getAllByRole('button', { name: /^(重试|Retry)$/i });
    fireEvent.click(singleRetryBtns[0]);

    await waitFor(() => {
      expect(mocks.retryAiBatchDrafts).toHaveBeenCalledWith([101], categories, mocks.toast);
      expect(mocks.toast).toHaveBeenCalledTimes(1);
    });

    const [message, toastType] = mocks.toast.mock.calls[0] as [string, string];
    expect(toastType).toBe('success');
    expect(message).toMatch(/成功 1 项.*失败 0 项|1 succeeded.*0 failed/);
    expect(message).not.toContain('{{');
  });

  it('keeps the review sheet closable while a repository job is running', () => {
    mocks.repositoriesJobRunning = true;
    const setOpen = vi.fn();
    mocks.useAiBatchReview.mockReturnValue({
      drafts: [makeFailedDraft(101)],
      isOpen: true,
      setOpen,
      hasUndoAvailable: false,
      isApplying: false,
      updateDraft: vi.fn(),
      toggleAllDrafts: vi.fn(),
      applySelectedDrafts: vi.fn(),
      discardDrafts: vi.fn(),
      undoLatestBatch: vi.fn(),
    });

    render(
      <TooltipProvider>
        <AiBatchReviewSheet allCategories={categories} />
      </TooltipProvider>,
    );

    const closeButton = screen.getByRole('button', { name: /关闭|Close/i });
    expect(closeButton).toBeEnabled();
    fireEvent.click(closeButton);
    expect(setOpen).toHaveBeenCalledWith(false);
  });

  it('never leaks raw {{count}} placeholder in filter tabs, excludes failed items from low-confidence, and shows busy banner when running', () => {
    mocks.repositoriesJobRunning = true;
    const failedDraft = makeFailedDraft(201);
    const lowConfDraft = {
      ...makeFailedDraft(202),
      failed: false,
      errorMessage: undefined,
      confidence: 'low' as const,
      selected: true,
    };

    mocks.useAiBatchReview.mockReturnValue({
      drafts: [failedDraft, lowConfDraft],
      isOpen: true,
      setOpen: vi.fn(),
      hasUndoAvailable: false,
      isApplying: false,
      updateDraft: vi.fn(),
      toggleAllDrafts: vi.fn(),
      applySelectedDrafts: vi.fn(),
      discardDrafts: vi.fn(),
      undoLatestBatch: vi.fn(),
    });

    render(
      <TooltipProvider>
        <AiBatchReviewSheet allCategories={categories} />
      </TooltipProvider>,
    );

    // Must not expose raw interpolation syntax anywhere in the sheet
    expect(document.body.textContent).not.toContain('{{count}}');

    // Busy banner is rendered when a repository job is running
    expect(screen.getByTestId('ai-batch-review-busy-banner')).toBeInTheDocument();

    // Low-confidence filter should show only the non-failed low-confidence draft (count 1)
    const lowConfBtn = screen.getByRole('button', { name: /低置信度|Low confidence/i });
    expect(lowConfBtn.textContent).toContain('1');
    fireEvent.click(lowConfBtn);
    expect(screen.getByText('acme/repo-202')).toBeInTheDocument();
    expect(screen.queryByText('acme/repo-201')).not.toBeInTheDocument();
  });

  it('exposes repo-scoped aria-label on category override trigger and uses opaque bg-sunken on unselected rows', () => {
    const unselectedDraft = {
      ...makeFailedDraft(301),
      failed: false,
      errorMessage: undefined,
      selected: false,
    };

    mocks.useAiBatchReview.mockReturnValue({
      drafts: [unselectedDraft],
      isOpen: true,
      setOpen: vi.fn(),
      hasUndoAvailable: false,
      isApplying: false,
      updateDraft: vi.fn(),
      toggleAllDrafts: vi.fn(),
      applySelectedDrafts: vi.fn(),
      discardDrafts: vi.fn(),
      undoLatestBatch: vi.fn(),
    });

    render(
      <TooltipProvider>
        <AiBatchReviewSheet allCategories={categories} />
      </TooltipProvider>,
    );

    const trigger = screen.getByRole('combobox', { name: /acme\/repo-301/i });
    expect(trigger).toBeInTheDocument();

    const draftCard = screen.getByTestId('ai-batch-draft-301');
    expect(draftCard.className).toContain('bg-sunken');
    expect(draftCard.className).not.toContain('opacity-80');
  });
});

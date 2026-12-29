import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  CircleX,
  LoaderCircle,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  TriangleAlert,
  Undo2,
} from 'lucide-react';
import type { Category } from '../types';
import { useT } from '../i18n/useT';
import { useOptionalDialog } from '../hooks/useDialog';
import { aiAnalysisJobController, useAIAnalysisJobs } from '../hooks/aiAnalysisJobController';
import { useAiBatchReview } from '../features/repositories/hooks/useAiBatchReview';
import {
  countAiBatchDraftBuckets,
  filterAiBatchDrafts,
  type AiBatchReviewFilter,
} from '../features/repositories/application/aiBatchReview';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from './ui/sheet';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { IconTooltipButton } from './ui/icon-tooltip';
import { CategoryGlyph } from './CategoryGlyph';

interface AiBatchReviewSheetProps {
  allCategories: Category[];
}

export const AiBatchReviewSheet: React.FC<AiBatchReviewSheetProps> = ({ allCategories }) => {
  const t = useT('repositories');
  const dialog = useOptionalDialog();
  const jobsSnapshot = useAIAnalysisJobs();
  const {
    drafts,
    isOpen,
    setOpen,
    hasUndoAvailable,
    isApplying,
    updateDraft,
    toggleAllDrafts,
    applySelectedDrafts,
    discardDrafts,
    undoLatestBatch,
  } = useAiBatchReview();

  const [filter, setFilter] = useState<AiBatchReviewFilter>('all');
  const [retryingIds, setRetryingIds] = useState<Set<number>>(() => new Set());

  const isRetrying = retryingIds.size > 0;
  const isBusy = isApplying || isRetrying || jobsSnapshot.repositories.isRunning;

  const counts = useMemo(() => countAiBatchDraftBuckets(drafts), [drafts]);
  const filteredDrafts = useMemo(() => filterAiBatchDrafts(drafts, filter), [drafts, filter]);
  const failedRepoIds = useMemo(
    () => drafts.filter((item) => item.failed).map((item) => item.repoId),
    [drafts],
  );
  const selectedCount = counts.selected;

  const handleRetryRepos = async (repoIds: number[]) => {
    if (isBusy || repoIds.length === 0) return;
    setRetryingIds(new Set(repoIds));
    try {
      const res = await aiAnalysisJobController.retryAiBatchDrafts(
        repoIds,
        allCategories,
        dialog?.toast,
      );
      if (res.retriedCount > 0) {
        dialog?.toast(
          t('aiBatchReview.retry-complete-toast', {
            success: res.successCount,
            failed: res.failedCount,
          }),
          res.failedCount > 0 ? 'warning' : 'success',
        );
      }
    } finally {
      setRetryingIds(new Set());
    }
  };

  const closeReview = () => setOpen(false);
  const toggleSelected = (repoId: number) => {
    const target = drafts.find((item) => item.repoId === repoId);
    if (!target || target.failed) return;
    updateDraft(repoId, { selected: !target.selected });
  };
  const selectAllVisible = (selected: boolean) => {
    if (isBusy) return;
    const visibleIds = filteredDrafts.filter((item) => !item.failed).map((item) => item.repoId);
    if (visibleIds.length === 0) return;
    toggleAllDrafts(visibleIds, selected);
  };
  const setCategoryOverride = (repoId: number, selectedCategory: string | null) => {
    if (isBusy) return;
    updateDraft(repoId, { selectedCategory });
  };

  const selectableCategories = allCategories.filter(
    (cat) => cat.id !== 'all' && cat.name.trim().toLowerCase() !== 'none',
  );

  const filterTabs: Array<{ id: AiBatchReviewFilter; label: string; count: number }> = [
    { id: 'all', label: t('aiBatchReview.filter-all'), count: counts.all },
    {
      id: 'category-changed',
      label: t('aiBatchReview.filter-category-changed'),
      count: counts.categoryChanged,
    },
    {
      id: 'low-confidence',
      label: t('aiBatchReview.filter-low-confidence'),
      count: counts.lowConfidence,
    },
    {
      id: 'failed',
      label: t('aiBatchReview.filter-failed'),
      count: counts.failed,
    },
    { id: 'locked', label: t('aiBatchReview.filter-locked'), count: counts.locked },
  ];

  const busyBannerMessage = isApplying
    ? t('aiBatchReview.busy-applying')
    : isRetrying
      ? t('aiBatchReview.busy-retrying')
      : jobsSnapshot.repositories.isRunning
        ? t('aiBatchReview.busy-job-running')
        : null;

  const selectableVisible = filteredDrafts.filter((item) => !item.failed);
  const allVisibleSelected =
    selectableVisible.length > 0 && selectableVisible.every((item) => item.selected);

  return (
    <Sheet open={isOpen} onOpenChange={(open) => !open && !isApplying && closeReview()}>
      <SheetContent
        side="right"
        className="flex h-full w-full flex-col gap-0 p-0 sm:max-w-[min(90vw,860px)]"
      >
        {/* Header */}
        <SheetHeader className="border-b border-subtle px-5 py-3.5 pr-12">
          <div className="flex items-center gap-2">
            <Sparkles className="size-4 text-accent-text" aria-hidden="true" />
            <SheetTitle className="text-title font-semibold text-foreground">
              {t('aiBatchReview.title')}
            </SheetTitle>
            <span className="inline-flex h-5 items-center rounded-full bg-accent-tint px-2 text-caption font-medium text-accent-text tabular-nums">
              {t('aiBatchReview.draft-count', { count: drafts.length })}
            </span>
          </div>
          <SheetDescription className="text-label-sm text-secondary">
            {t('aiBatchReview.subtitle')}
          </SheetDescription>
        </SheetHeader>

        {/* Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-subtle bg-sunken/50 px-5 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {filterTabs.map((tab) => {
              const active = filter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setFilter(tab.id)}
                  className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-label-sm font-medium transition-colors ${
                    active
                      ? 'bg-accent-tint text-accent-text'
                      : 'bg-raised text-secondary hover:bg-fill-hover hover:text-foreground'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className="text-caption tabular-nums opacity-80">{tab.count}</span>
                </button>
              );
            })}
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => selectAllVisible(!allVisibleSelected)}
              disabled={selectableVisible.length === 0 || isBusy}
              className="h-7 px-2 text-label-sm text-secondary hover:text-foreground"
            >
              {allVisibleSelected
                ? t('aiBatchReview.deselect-visible')
                : t('aiBatchReview.select-visible')}
            </Button>
          </div>
        </div>

        {/* Local persistence & partial-commit safety notice */}
        <div className="flex items-center gap-2 border-b border-subtle bg-paper/70 px-5 py-2 text-caption text-secondary">
          <ShieldCheck className="size-3.5 shrink-0 text-accent-text" aria-hidden="true" />
          <span>{t('aiBatchReview.draft-persistence-hint')}</span>
        </div>

        {/* Busy state banner */}
        {busyBannerMessage && (
          <div
            role="status"
            data-testid="ai-batch-review-busy-banner"
            className="flex items-center gap-2 border-b border-warning/30 bg-warning-tint/60 px-5 py-2 text-caption font-medium text-warning"
          >
            <LoaderCircle className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
            <span>{busyBannerMessage}</span>
          </div>
        )}

        {/* Draft List */}
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-auto p-4">
          {filteredDrafts.length === 0 ? (
            <div className="flex h-48 flex-col items-center justify-center rounded-lg border border-dashed border-subtle text-center">
              <p className="text-label text-secondary">{t('aiBatchReview.empty-filter-state')}</p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredDrafts.map((item) => {
                const effectiveCategory = item.selectedCategory ?? '';
                const suggestedCategoryNormalized = item.suggestedCategory ?? null;
                const selectedCategoryNormalized = item.selectedCategory ?? null;
                const isOverridden =
                  !item.failed &&
                  !item.categoryLocked &&
                  selectedCategoryNormalized !== suggestedCategoryNormalized;
                return (
                  <div
                    key={item.repoId}
                    data-testid={`ai-batch-draft-${item.repoId}`}
                    className={`rounded-lg border p-3.5 transition-colors ${
                      item.failed
                        ? 'border-destructive/30 bg-destructive-tint/40'
                        : item.selected
                          ? 'border-accent-solid/40 bg-raised shadow-elev-0'
                          : 'border-subtle bg-sunken'
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      <Checkbox
                        checked={item.selected && !item.failed}
                        disabled={item.failed || isBusy}
                        onCheckedChange={() => toggleSelected(item.repoId)}
                        aria-label={item.repoFullName}
                        className="mt-0.5"
                      />
                      <div className="min-w-0 flex-1 space-y-2">
                        {/* Top row: repo name + badges */}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="truncate font-mono text-label font-medium text-foreground">
                              {item.repoFullName}
                            </span>
                            {item.categoryLocked && (
                              <span className="inline-flex h-5 items-center gap-1 rounded-xs bg-warning-tint px-1.5 text-caption font-medium text-warning">
                                <Lock className="size-3" aria-hidden="true" />
                                <span>{t('aiBatchReview.badge-locked')}</span>
                              </span>
                            )}
                            {item.failed ? (
                              <span className="inline-flex h-5 items-center gap-1 rounded-xs bg-destructive-tint px-1.5 text-caption font-medium text-destructive">
                                <CircleX className="size-3" aria-hidden="true" />
                                <span>{t('aiBatchReview.badge-failed')}</span>
                              </span>
                            ) : item.confidence === 'low' ? (
                              <span className="inline-flex h-5 items-center gap-1 rounded-xs bg-warning-tint px-1.5 text-caption font-medium text-warning">
                                <TriangleAlert className="size-3" aria-hidden="true" />
                                <span>{t('aiBatchReview.badge-low-confidence')}</span>
                              </span>
                            ) : null}
                          </div>

                          {/* Category Override Select or Failed Retry Button */}
                          {item.failed ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={isBusy}
                              onClick={() => void handleRetryRepos([item.repoId])}
                              className="h-7 gap-1.5 text-caption"
                            >
                              {retryingIds.has(item.repoId) ? (
                                <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
                              ) : (
                                <RefreshCw className="size-3" aria-hidden="true" />
                              )}
                              <span>{t('aiBatchReview.retry-single')}</span>
                            </Button>
                          ) : (
                            <div className="flex items-center gap-1.5">
                              <span className="text-caption text-tertiary">
                                {item.oldCategory || t('aiBatchReview.uncategorized')}
                              </span>
                              <ArrowRight className="size-3 text-tertiary" aria-hidden="true" />
                              {item.categoryLocked ? (
                                <span className="rounded-xs bg-fill-hover px-2 py-0.5 text-caption font-medium text-secondary">
                                  {item.oldCategory || t('aiBatchReview.uncategorized')}
                                </span>
                              ) : (
                                <div className="flex items-center gap-1.5">
                                  <Select
                                    disabled={isBusy}
                                    value={effectiveCategory || '__none__'}
                                    onValueChange={(val) =>
                                      setCategoryOverride(
                                        item.repoId,
                                        val === '__none__' ? null : val,
                                      )
                                    }
                                  >
                                    <SelectTrigger
                                      className="h-7 w-40 text-caption"
                                      aria-label={t('aiBatchReview.select-category-for-repo', {
                                        repo: item.repoFullName,
                                      })}
                                    >
                                      <SelectValue
                                        placeholder={t('aiBatchReview.select-category')}
                                      />
                                    </SelectTrigger>
                                    <SelectContent>
                                      <SelectItem value="__none__">
                                        {t('aiBatchReview.uncategorized')}
                                      </SelectItem>
                                      {selectableCategories.map((cat) => (
                                        <SelectItem key={cat.id} value={cat.name}>
                                          <span className="flex items-center gap-1.5">
                                            <CategoryGlyph
                                              icon={cat.icon}
                                              name={cat.name}
                                              categoryId={cat.id}
                                            />
                                            <span>{cat.name}</span>
                                          </span>
                                        </SelectItem>
                                      ))}
                                    </SelectContent>
                                  </Select>
                                  {isOverridden && (
                                    <>
                                      <span className="inline-flex h-5 items-center rounded-xs bg-accent-tint px-1.5 text-caption font-medium text-accent-text">
                                        {t('aiBatchReview.category-overridden')}
                                      </span>
                                      <IconTooltipButton
                                        label={t('aiBatchReview.reset-to-ai-suggestion')}
                                        side="top"
                                        disabled={isBusy}
                                        onClick={() =>
                                          setCategoryOverride(
                                            item.repoId,
                                            suggestedCategoryNormalized,
                                          )
                                        }
                                        className="size-6 rounded-sm text-tertiary hover:bg-fill-hover hover:text-foreground"
                                      >
                                        <RotateCcw className="size-3" aria-hidden="true" />
                                      </IconTooltipButton>
                                    </>
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </div>

                        {/* Confidence reason or failure message */}
                        {item.failed && item.errorMessage ? (
                          <p className="text-caption text-destructive">{item.errorMessage}</p>
                        ) : item.confidenceReasonKey ? (
                          <p className="text-caption text-warning">{t(item.confidenceReasonKey)}</p>
                        ) : null}

                        {/* Summary preview */}
                        {!item.failed && item.suggestedSummary && (
                          <p className="line-clamp-2 text-label-sm leading-relaxed text-secondary">
                            {item.suggestedSummary}
                          </p>
                        )}

                        {/* Tags preview */}
                        {!item.failed && item.suggestedTags && item.suggestedTags.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {item.suggestedTags.slice(0, 6).map((tag) => (
                              <span
                                key={tag}
                                className="inline-flex h-5 items-center rounded-xs bg-fill-hover px-1.5 text-caption text-secondary"
                              >
                                {tag}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-subtle bg-sunken/50 px-5 py-3">
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={isBusy}
              onClick={() => void discardDrafts()}
              className="h-control-sm gap-1.5 text-label-sm text-destructive hover:bg-destructive-tint hover:text-destructive"
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
              <span>{t('aiBatchReview.discard-all')}</span>
            </Button>
            {hasUndoAvailable && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isBusy}
                onClick={() => void undoLatestBatch()}
                className="h-control-sm gap-1.5 text-label-sm"
              >
                <Undo2 className="size-3.5" aria-hidden="true" />
                <span>{t('aiBatchReview.undo-last-commit')}</span>
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            {failedRepoIds.length > 0 && (
              <Button
                type="button"
                variant="outline"
                size="md"
                disabled={isBusy}
                onClick={() => void handleRetryRepos(failedRepoIds)}
                className="gap-1.5 border-destructive/30 text-destructive hover:bg-destructive-tint hover:text-destructive"
              >
                {isRetrying ? (
                  <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <RefreshCw className="size-3.5" aria-hidden="true" />
                )}
                <span>{t('aiBatchReview.retry-failed', { count: failedRepoIds.length })}</span>
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="md"
              disabled={isApplying}
              onClick={closeReview}
            >
              {t('aiBatchReview.close')}
            </Button>
            <Button
              type="button"
              variant="primary"
              size="md"
              disabled={selectedCount === 0 || isBusy}
              onClick={() => void applySelectedDrafts()}
              className="gap-1.5"
            >
              <Check className="size-3.5" aria-hidden="true" />
              <span>{t('aiBatchReview.apply-selected', { count: selectedCount })}</span>
            </Button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
};

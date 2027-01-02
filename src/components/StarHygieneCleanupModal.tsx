import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ChartColumn,
  CircleCheck,
  CircleX,
  Clock,
  Download,
  ExternalLink,
  GitFork,
  LoaderCircle,
  RotateCcw,
  Search,
  ShieldAlert,
  Sparkles,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import type { AdoptionStatus, Category, Repository } from '../types';
import { ADOPTION_STATUS_META } from './adoptionStatusMeta';
import { useT } from '../i18n/useT';
import { formatList } from '../i18n/format';
import { useOptionalDialog } from '../hooks/useDialog';
import { useAppStore } from '../store/useAppStore';
import { Modal } from './Modal';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from './ui/sheet';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import { Checkbox } from './ui/checkbox';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip';
import {
  computeStarAnalytics,
  resolveRepositoryGitHubUrl,
  type StarHygieneCandidate,
} from '../features/repositories/application/starAnalytics';
import {
  MAX_STAR_HYGIENE_BATCH_SIZE,
  type StarHygieneCleanupRunState,
} from '../features/repositories/hooks/useStarHygieneCleanup';

const HYGIENE_PAGE_SIZE = 40;
const LONG_ERROR_THRESHOLD = 100;

export interface StarHygieneCleanupModalProps {
  isOpen: boolean;
  onClose: () => void;
  candidates: StarHygieneCandidate[];
  initialSelectedIds?: number[];
  hasGithubToken?: boolean;
  runState: StarHygieneCleanupRunState;
  onStartCleanup: (repoIds: number[], preserveLocalNotes: boolean) => void;
  onCancelCleanup: () => void;
}

export const StarHygieneCleanupModal: React.FC<StarHygieneCleanupModalProps> = ({
  isOpen,
  onClose,
  candidates,
  initialSelectedIds,
  hasGithubToken = true,
  runState,
  onStartCleanup,
  onCancelCleanup,
}) => {
  const t = useT('repositories');
  const dialog = useOptionalDialog();
  const [preserveLocalNotes, setPreserveLocalNotes] = useState(true);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [truncatedInitialCount, setTruncatedInitialCount] = useState(0);
  const [expandedErrorIds, setExpandedErrorIds] = useState<Set<number>>(new Set());
  const wasOpenRef = useRef(false);

  const phase: 'preview' | 'running' | 'summary' = runState.isRunning
    ? 'running'
    : runState.items.length > 0
      ? 'summary'
      : 'preview';

  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      setTruncatedInitialCount(0);
      setExpandedErrorIds(new Set());
      return;
    }
    if (phase !== 'preview' || wasOpenRef.current) return;
    wasOpenRef.current = true;
    setPreserveLocalNotes(true);
    const validCandidateIds = new Set(candidates.map((c) => c.repo.id));
    const validInitialIds = (initialSelectedIds ?? []).filter((id) => validCandidateIds.has(id));
    if (validInitialIds.length > 0) {
      setTruncatedInitialCount(
        validInitialIds.length > MAX_STAR_HYGIENE_BATCH_SIZE ? validInitialIds.length : 0,
      );
      setSelectedIds(new Set(validInitialIds.slice(0, MAX_STAR_HYGIENE_BATCH_SIZE)));
    } else {
      setTruncatedInitialCount(0);
      setSelectedIds(
        new Set(
          candidates
            .filter((c) => c.preselected)
            .slice(0, MAX_STAR_HYGIENE_BATCH_SIZE)
            .map((c) => c.repo.id),
        ),
      );
    }
  }, [isOpen, phase, candidates, initialSelectedIds]);

  const effectiveSelectedIds = useMemo(() => {
    const valid = new Set(candidates.map((c) => c.repo.id));
    return Array.from(selectedIds)
      .filter((id) => valid.has(id))
      .slice(0, MAX_STAR_HYGIENE_BATCH_SIZE);
  }, [candidates, selectedIds]);

  const isAtBatchLimit = effectiveSelectedIds.length >= MAX_STAR_HYGIENE_BATCH_SIZE;

  const toggleItem = (repoId: number) => {
    const validIds = new Set(candidates.map((c) => c.repo.id));
    setSelectedIds((prev) => {
      const next = new Set(Array.from(prev).filter((id) => validIds.has(id)));
      if (next.has(repoId)) next.delete(repoId);
      else if (next.size < MAX_STAR_HYGIENE_BATCH_SIZE) next.add(repoId);
      return next;
    });
  };

  const handleConfirmAndStartCleanup = async () => {
    if (!hasGithubToken || effectiveSelectedIds.length === 0) return;
    if (!preserveLocalNotes && dialog) {
      const confirmed = await dialog.confirm(
        t('starAnalytics.permanent-cleanup-confirm-title', {
          count: effectiveSelectedIds.length,
        }),
        t('starAnalytics.permanent-cleanup-confirm-message', {
          count: effectiveSelectedIds.length,
        }),
        {
          type: 'danger',
          confirmText: t('starAnalytics.permanent-cleanup-confirm-action'),
          cancelText: t('starAnalytics.cancel'),
        },
      );
      if (!confirmed) return;
    }
    onStartCleanup(effectiveSelectedIds, preserveLocalNotes);
  };

  const toggleSelectAll = () => {
    if (effectiveSelectedIds.length === Math.min(candidates.length, MAX_STAR_HYGIENE_BATCH_SIZE)) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(
        new Set(candidates.slice(0, MAX_STAR_HYGIENE_BATCH_SIZE).map((c) => c.repo.id)),
      );
    }
  };

  const successCount = runState.items.filter((i) => i.status === 'success').length;
  const failedCount = runState.items.filter((i) => i.status === 'failed').length;
  const cancelledCount = runState.items.filter((i) => i.status === 'cancelled').length;
  const retryIds = useMemo(
    () =>
      runState.items
        .filter((i) => i.status === 'failed' || i.status === 'cancelled')
        .map((i) => i.repoId),
    [runState.items],
  );

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      closeDisabled={phase === 'running'}
      title={t('starAnalytics.hygiene-modal-title')}
      maxWidth="max-w-2xl"
      scrollable
      footer={() => (
        <div className="flex items-center justify-between gap-2">
          <div className="text-caption text-tertiary tabular-nums">
            {phase === 'preview' &&
              t('starAnalytics.hygiene-selected-count', {
                selected: effectiveSelectedIds.length,
                total: candidates.length,
              })}
            {phase === 'running' &&
              t('starAnalytics.hygiene-progress-count', {
                completed: runState.completedCount,
                total: runState.totalCount,
              })}
            {phase === 'summary' &&
              t('starAnalytics.hygiene-summary-counts', {
                success: successCount,
                failed: failedCount,
                cancelled: cancelledCount,
              })}
          </div>
          <div className="flex items-center gap-2">
            {phase === 'preview' && (
              <>
                <Button type="button" variant="outline" size="md" onClick={onClose}>
                  {t('starAnalytics.cancel')}
                </Button>
                <Button
                  type="button"
                  variant={preserveLocalNotes ? 'primary' : 'destructive'}
                  size="md"
                  disabled={!hasGithubToken || effectiveSelectedIds.length === 0}
                  onClick={() => void handleConfirmAndStartCleanup()}
                >
                  {t('starAnalytics.hygiene-start-cleanup', {
                    count: effectiveSelectedIds.length,
                  })}
                </Button>
              </>
            )}
            {phase === 'running' && (
              <Button type="button" variant="destructive" size="md" onClick={onCancelCleanup}>
                {t('starAnalytics.hygiene-stop')}
              </Button>
            )}
            {phase === 'summary' && (
              <>
                {retryIds.length > 0 && (
                  <Button
                    type="button"
                    variant="outline"
                    size="md"
                    data-testid="star-hygiene-retry-btn"
                    onClick={() => onStartCleanup(retryIds, runState.preserveLocalNotes)}
                    className="gap-1.5"
                  >
                    <RotateCcw className="size-3.5" aria-hidden="true" />
                    <span>
                      {t('starAnalytics.hygiene-retry-failed-cancelled', {
                        count: retryIds.length,
                      })}
                    </span>
                  </Button>
                )}
                <Button type="button" variant="primary" size="md" onClick={onClose}>
                  {t('starAnalytics.done')}
                </Button>
              </>
            )}
          </div>
        </div>
      )}
    >
      {phase === 'preview' && (
        <div className="space-y-4">
          {!hasGithubToken && (
            <div
              role="alert"
              data-testid="hygiene-missing-token-banner"
              className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive-tint/50 p-3 text-caption text-destructive"
            >
              <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>{t('starAnalytics.missing-github-token-banner')}</span>
            </div>
          )}

          <p className="text-label-sm text-secondary">
            {t('starAnalytics.hygiene-modal-description', {
              limit: MAX_STAR_HYGIENE_BATCH_SIZE,
            })}
          </p>

          <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-subtle bg-sunken/60 p-3">
            <Checkbox
              checked={preserveLocalNotes}
              onCheckedChange={(checked) => setPreserveLocalNotes(checked === true)}
              className="mt-0.5"
            />
            <div className="min-w-0 flex-1">
              <div className="text-label font-medium text-foreground">
                {t('starAnalytics.preserve-local-notes-label')}
              </div>
              <p className="mt-0.5 text-caption text-secondary">
                {t('starAnalytics.preserve-local-notes-hint')}
              </p>
            </div>
          </label>

          {!preserveLocalNotes && (
            <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive-tint/40 p-2.5 text-caption text-destructive">
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span>{t('starAnalytics.permanent-remove-warning')}</span>
            </div>
          )}

          <div className="flex items-center justify-between">
            <span className="text-label-sm font-medium text-foreground">
              {t('starAnalytics.hygiene-candidates-heading')}
            </span>
            <Button type="button" variant="ghost" size="sm" onClick={toggleSelectAll}>
              {effectiveSelectedIds.length ===
              Math.min(candidates.length, MAX_STAR_HYGIENE_BATCH_SIZE)
                ? t('starAnalytics.deselect-all')
                : t('starAnalytics.select-all')}
            </Button>
          </div>

          {truncatedInitialCount > 0 && (
            <div
              role="status"
              data-testid="hygiene-initial-truncated-banner"
              className="flex items-start gap-2 rounded-md border border-status-amber/40 bg-warning-tint/60 p-2.5 text-caption text-status-amber"
            >
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span>
                {t('starAnalytics.hygiene-initial-truncated', {
                  initial: truncatedInitialCount,
                  limit: MAX_STAR_HYGIENE_BATCH_SIZE,
                })}
              </span>
            </div>
          )}

          {isAtBatchLimit && (
            <div
              role="status"
              data-testid="hygiene-batch-limit-banner"
              className="flex items-start gap-2 rounded-md border border-status-amber/40 bg-warning-tint/60 p-2.5 text-caption text-status-amber"
            >
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span>
                {t('starAnalytics.batch-limit-reached', {
                  limit: MAX_STAR_HYGIENE_BATCH_SIZE,
                })}
              </span>
            </div>
          )}

          <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
            {candidates.map((candidate) => {
              const checked = selectedIds.has(candidate.repo.id);
              const disabled = !checked && isAtBatchLimit;
              const description = (candidate.repo.description ?? '').trim();
              const githubUrl = resolveRepositoryGitHubUrl(candidate.repo);
              return (
                <div
                  key={candidate.repo.id}
                  data-testid={`cleanup-modal-candidate-row-${candidate.repo.id}`}
                  title={
                    disabled
                      ? t('starAnalytics.batch-limit-item-disabled', {
                          limit: MAX_STAR_HYGIENE_BATCH_SIZE,
                        })
                      : undefined
                  }
                  className={`flex items-start justify-between gap-2 rounded-lg border border-subtle bg-raised p-2.5 transition-colors ${
                    disabled ? 'opacity-60' : 'hover:bg-fill-hover'
                  }`}
                >
                  <label
                    className={`flex min-w-0 flex-1 items-start gap-2.5 ${
                      disabled ? 'cursor-not-allowed' : 'cursor-pointer'
                    }`}
                  >
                    <Checkbox
                      checked={checked}
                      disabled={disabled}
                      onCheckedChange={() => toggleItem(candidate.repo.id)}
                      aria-label={candidate.repo.full_name}
                      className="mt-0.5 shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span
                          className="min-w-0 truncate font-mono text-label-sm font-medium text-foreground"
                          title={candidate.repo.full_name}
                        >
                          {candidate.repo.full_name}
                        </span>
                        {(candidate.reason === 'archived' || candidate.reason === 'both') && (
                          <Badge
                            variant="outline"
                            className="shrink-0 whitespace-nowrap border-status-amber/40 bg-warning-tint/60 text-caption text-status-amber"
                          >
                            <Archive className="mr-1 size-3" aria-hidden="true" />
                            {t('starAnalytics.badge-archived')}
                          </Badge>
                        )}
                        {(candidate.reason === 'stale' || candidate.reason === 'both') && (
                          <Badge
                            variant="outline"
                            className="shrink-0 whitespace-nowrap text-caption"
                          >
                            <Clock className="mr-1 size-3" aria-hidden="true" />
                            {t('starAnalytics.badge-stale-months', {
                              months: candidate.monthsSincePush,
                            })}
                          </Badge>
                        )}
                        {candidate.hasLocalAssets && (
                          <Badge
                            variant="secondary"
                            className="shrink-0 whitespace-nowrap bg-accent-tint text-caption text-accent-text"
                          >
                            {t('starAnalytics.badge-has-local-notes')}
                          </Badge>
                        )}
                      </div>
                      {description ? (
                        <p
                          className="mt-1 line-clamp-2 break-words text-caption leading-relaxed text-secondary"
                          title={description}
                          data-testid={`cleanup-modal-candidate-description-${candidate.repo.id}`}
                        >
                          {description}
                        </p>
                      ) : (
                        <p
                          className="mt-1 text-caption italic text-tertiary"
                          data-testid={`cleanup-modal-candidate-no-description-${candidate.repo.id}`}
                        >
                          {t('starAnalytics.no-description')}
                        </p>
                      )}
                      {candidate.repo.custom_notes && (
                        <p className="mt-1 line-clamp-1 text-caption text-tertiary">
                          {candidate.repo.custom_notes}
                        </p>
                      )}
                    </div>
                  </label>
                  {githubUrl && (
                    <a
                      href={githubUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      title={t('starAnalytics.view-on-github')}
                      aria-label={t('starAnalytics.view-on-github-repo', {
                        repo: candidate.repo.full_name,
                      })}
                      data-testid={`cleanup-modal-open-github-${candidate.repo.id}`}
                      className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-tertiary transition-colors hover:bg-accent-tint/70 hover:text-accent-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                    >
                      <ExternalLink className="size-3.5" aria-hidden="true" />
                    </a>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {(phase === 'running' || phase === 'summary') && (
        <div className="space-y-3">
          {phase === 'summary' && (
            <div className="grid grid-cols-3 gap-2">
              <div className="rounded-lg border border-subtle bg-raised p-2.5 text-center">
                <div className="text-title font-semibold text-status-green tabular-nums">
                  {successCount}
                </div>
                <div className="text-caption text-secondary">
                  {t('starAnalytics.summary-success')}
                </div>
              </div>
              <div className="rounded-lg border border-subtle bg-raised p-2.5 text-center">
                <div className="text-title font-semibold text-destructive tabular-nums">
                  {failedCount}
                </div>
                <div className="text-caption text-secondary">
                  {t('starAnalytics.summary-failed')}
                </div>
              </div>
              <div className="rounded-lg border border-subtle bg-raised p-2.5 text-center">
                <div className="text-title font-semibold text-tertiary tabular-nums">
                  {cancelledCount}
                </div>
                <div className="text-caption text-secondary">
                  {t('starAnalytics.summary-cancelled')}
                </div>
              </div>
            </div>
          )}

          <div className="max-h-80 space-y-1.5 overflow-y-auto pr-1">
            {runState.items.map((item) => {
              const errorReason = item.errorReason;
              const isLongError = Boolean(
                errorReason &&
                (errorReason.length > LONG_ERROR_THRESHOLD || errorReason.includes('\n')),
              );
              const isExpanded = expandedErrorIds.has(item.repoId);
              return (
                <div
                  key={item.repoId}
                  className="flex items-start justify-between gap-2 rounded-md border border-subtle bg-raised px-3 py-2 text-label-sm"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-mono text-foreground">{item.fullName}</div>
                    {errorReason && (
                      <div className="mt-0.5 space-y-1">
                        <div
                          title={errorReason}
                          data-testid={`star-hygiene-error-${item.repoId}`}
                          className={`break-words whitespace-pre-wrap text-caption leading-relaxed text-destructive ${
                            isLongError && !isExpanded ? 'line-clamp-2' : ''
                          }`}
                        >
                          {errorReason}
                        </div>
                        {isLongError && (
                          <button
                            type="button"
                            data-testid={`star-hygiene-error-toggle-${item.repoId}`}
                            onClick={() =>
                              setExpandedErrorIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(item.repoId)) next.delete(item.repoId);
                                else next.add(item.repoId);
                                return next;
                              })
                            }
                            className="rounded-xs text-caption font-medium text-accent-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                          >
                            {isExpanded
                              ? t('starAnalytics.collapse-error')
                              : t('starAnalytics.expand-error')}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="mt-0.5 shrink-0">
                    {item.status === 'running' && (
                      <LoaderCircle className="size-4 animate-spin text-accent-text" />
                    )}
                    {item.status === 'success' && (
                      <CircleCheck className="size-4 text-status-green" />
                    )}
                    {item.status === 'failed' && <CircleX className="size-4 text-destructive" />}
                    {item.status === 'cancelled' && (
                      <ShieldAlert className="size-4 text-tertiary" />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </Modal>
  );
};

export interface StarAnalyticsOverviewSheetProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  repositories: Repository[];
  allCategories: Category[];
  initialTab?: 'profile' | 'hygiene';
  focusRepoId?: number | null;
  onFilterByLanguage: (language: string) => void;
  onFilterByLicense: (license: string) => void;
  onFilterByCategory: (categoryId: string) => void;
  onFilterByAdoptionStatus?: (status: AdoptionStatus) => void;
  onFilterUnanalyzed: () => void;
  onOpenCleanupModal: (selectedIds?: number[]) => void;
  onExportTombstones: (tombstones: readonly Repository[]) => void;
  onDeleteTombstone: (repoId: number) => void;
  onExploreForks?: (repo: Repository) => void;
  onFindSimilar?: (repo: Repository) => void;
}

export const StarAnalyticsOverviewSheet: React.FC<StarAnalyticsOverviewSheetProps> = ({
  isOpen,
  onOpenChange,
  repositories,
  allCategories,
  initialTab,
  focusRepoId = null,
  onFilterByLanguage,
  onFilterByLicense,
  onFilterByCategory,
  onFilterByAdoptionStatus,
  onFilterUnanalyzed,
  onOpenCleanupModal,
  onExportTombstones,
  onDeleteTombstone,
  onExploreForks,
  onFindSimilar,
}) => {
  const t = useT('repositories');
  const language = useAppStore((state) => state.language);
  const dialog = useOptionalDialog();
  const [activeTab, setActiveTab] = useState<'profile' | 'hygiene'>(initialTab ?? 'profile');
  const [highlightedRepoId, setHighlightedRepoId] = useState<number | null>(null);
  const [selectedHygieneIds, setSelectedHygieneIds] = useState<Set<number>>(new Set());
  const [visibleHygieneCount, setVisibleHygieneCount] = useState<number>(HYGIENE_PAGE_SIZE);
  const drawerBodyRef = useRef<HTMLDivElement | null>(null);

  const analytics = useMemo(
    () => computeStarAnalytics(repositories, allCategories),
    [repositories, allCategories],
  );

  useEffect(() => {
    if (!isOpen) {
      setVisibleHygieneCount(HYGIENE_PAGE_SIZE);
      setHighlightedRepoId(null);
      return;
    }
    if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [isOpen, initialTab]);

  useEffect(() => {
    if (!isOpen || !focusRepoId) return;
    setActiveTab('hygiene');
    setHighlightedRepoId(focusRepoId);
    const frameId = window.requestAnimationFrame(() => {
      const target = drawerBodyRef.current?.querySelector<HTMLElement>(
        `[data-tombstone-repo-id="${focusRepoId}"]`,
      );
      target?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    });
    const timer = window.setTimeout(() => {
      setHighlightedRepoId((current) => (current === focusRepoId ? null : current));
    }, 2600);
    return () => {
      window.cancelAnimationFrame(frameId);
      window.clearTimeout(timer);
    };
  }, [isOpen, focusRepoId]);

  useEffect(() => {
    const validIds = new Set(analytics.hygieneCandidates.map((c) => c.repo.id));
    setSelectedHygieneIds((prev) => {
      let changed = false;
      const next = new Set<number>();
      for (const id of prev) {
        if (validIds.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [analytics.hygieneCandidates]);

  const handleRequestDeleteTombstone = async (repo: Repository) => {
    if (!dialog) return;
    const assets: string[] = [];
    if ((repo.custom_notes || '').trim().length > 0) {
      assets.push(t('starAnalytics.asset-custom-notes'));
    }
    if ((repo.custom_alias || '').trim().length > 0) {
      assets.push(t('starAnalytics.asset-custom-alias'));
    }
    if ((repo.custom_description || '').trim().length > 0) {
      assets.push(t('starAnalytics.asset-custom-description'));
    }
    if ((repo.custom_tags?.length ?? 0) > 0) {
      assets.push(t('starAnalytics.asset-custom-tags'));
    }
    if ((repo.ai_summary || '').trim().length > 0) {
      assets.push(t('starAnalytics.asset-ai-summary'));
    }

    const message =
      assets.length > 0
        ? t('starAnalytics.delete-tombstone-confirm-message-with-assets', {
            repo: repo.full_name,
            assets: formatList(assets, language),
          })
        : t('starAnalytics.delete-tombstone-confirm-message', {
            repo: repo.full_name,
          });

    const confirmed = await dialog.confirm(
      t('starAnalytics.delete-tombstone-confirm-title'),
      message,
      {
        type: 'danger',
        confirmText: t('starAnalytics.delete-tombstone-confirm-action'),
        cancelText: t('starAnalytics.cancel'),
        extraActionText: t('starAnalytics.export-markdown-backup'),
        onExtraAction: () => onExportTombstones([repo]),
      },
    );
    if (confirmed) {
      onDeleteTombstone(repo.id);
    }
  };

  const maxMonthlyCount = useMemo(
    () => Math.max(1, ...analytics.monthlyGrowth.map((p) => p.count)),
    [analytics.monthlyGrowth],
  );

  const isDrawerAtBatchLimit = selectedHygieneIds.size >= MAX_STAR_HYGIENE_BATCH_SIZE;

  const toggleHygieneSelection = (repoId: number) => {
    setSelectedHygieneIds((prev) => {
      const next = new Set(prev);
      if (next.has(repoId)) next.delete(repoId);
      else if (next.size < MAX_STAR_HYGIENE_BATCH_SIZE) next.add(repoId);
      return next;
    });
  };

  return (
    <Sheet open={isOpen} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="flex h-full w-full flex-col gap-0 p-0 sm:max-w-[min(90vw,680px)]"
        data-testid="star-analytics-drawer"
      >
        <SheetHeader className="border-b border-subtle px-5 py-3.5 pr-12">
          <div className="flex items-center gap-2">
            <ChartColumn className="size-4 text-accent-text" aria-hidden="true" />
            <SheetTitle className="text-title font-semibold text-foreground">
              {t('starAnalytics.drawer-title')}
            </SheetTitle>
          </div>
          <SheetDescription className="text-label-sm text-secondary">
            {t('starAnalytics.drawer-subtitle')}
          </SheetDescription>
        </SheetHeader>

        {/* Tab Bar */}
        <div className="flex items-center gap-1.5 border-b border-subtle bg-sunken/50 px-5 py-2">
          <button
            type="button"
            aria-pressed={activeTab === 'profile'}
            onClick={() => setActiveTab('profile')}
            className={`inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-label-sm font-medium transition-colors ${
              activeTab === 'profile'
                ? 'bg-accent-tint text-accent-text'
                : 'bg-raised text-secondary hover:bg-fill-hover hover:text-foreground'
            }`}
          >
            <ChartColumn className="size-3.5" aria-hidden="true" />
            <span>{t('starAnalytics.tab-profile')}</span>
          </button>
          <button
            type="button"
            aria-pressed={activeTab === 'hygiene'}
            onClick={() => setActiveTab('hygiene')}
            className={`inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-label-sm font-medium transition-colors ${
              activeTab === 'hygiene'
                ? 'bg-accent-tint text-accent-text'
                : 'bg-raised text-secondary hover:bg-fill-hover hover:text-foreground'
            }`}
          >
            <ShieldAlert className="size-3.5" aria-hidden="true" />
            <span>{t('starAnalytics.tab-hygiene')}</span>
            {(analytics.tombstones.length > 0 || analytics.hygieneCandidates.length > 0) && (
              <span className="rounded-full bg-warning-tint px-1.5 text-caption font-medium text-warning tabular-nums">
                {analytics.tombstones.length + analytics.hygieneCandidates.length}
              </span>
            )}
          </button>
        </div>

        {/* Body */}
        <div ref={drawerBodyRef} className="min-h-0 flex-1 overflow-y-auto p-5 scrollbar-auto">
          {activeTab === 'profile' ? (
            <div className="space-y-5">
              {/* Coverage Summary Cards */}
              <div className="grid grid-cols-3 gap-2.5">
                <div className="rounded-lg border border-subtle bg-raised p-3">
                  <div className="text-caption text-tertiary">
                    {t('starAnalytics.metric-active-stars')}
                  </div>
                  <div className="mt-1 text-title font-semibold text-foreground tabular-nums">
                    {analytics.coverage.totalActive}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onFilterUnanalyzed();
                    onOpenChange(false);
                  }}
                  className="rounded-lg border border-subtle bg-raised p-3 text-left transition-colors hover:bg-fill-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                >
                  <div className="flex items-center justify-between text-caption text-tertiary">
                    <span>{t('starAnalytics.metric-ai-coverage')}</span>
                    <Sparkles className="size-3 text-accent-text" aria-hidden="true" />
                  </div>
                  <div className="mt-1 text-title font-semibold text-foreground tabular-nums">
                    {Math.round(analytics.coverage.aiCoverageRatio * 100)}%
                  </div>
                  <div className="text-caption text-secondary tabular-nums">
                    {analytics.coverage.aiSummarizedCount} / {analytics.coverage.totalActive}
                  </div>
                </button>
                <div className="rounded-lg border border-subtle bg-raised p-3">
                  <div className="text-caption text-tertiary">
                    {t('starAnalytics.metric-vector-coverage')}
                  </div>
                  <div className="mt-1 text-title font-semibold text-foreground tabular-nums">
                    {Math.round(analytics.coverage.vectorCoverageRatio * 100)}%
                  </div>
                  <div className="text-caption text-secondary tabular-nums">
                    {analytics.coverage.vectorIndexedCount} / {analytics.coverage.totalActive}
                  </div>
                </div>
              </div>

              {/* 12-Month Growth Sparkline */}
              <div className="rounded-lg border border-subtle bg-raised p-3.5">
                <div className="mb-2.5 flex items-center justify-between">
                  <span className="text-label font-medium text-foreground">
                    {t('starAnalytics.section-monthly-trend')}
                  </span>
                  <span className="text-caption text-tertiary">
                    {t('starAnalytics.last-12-months')}
                  </span>
                </div>
                <div className="flex h-20 items-end gap-1.5">
                  {analytics.monthlyGrowth.map((point) => {
                    const heightPct = Math.max(
                      8,
                      Math.round((point.count / maxMonthlyCount) * 100),
                    );
                    return (
                      <div
                        key={point.month}
                        className="flex flex-1 flex-col items-center gap-1"
                        title={`${point.month}: ${point.count}`}
                      >
                        <div className="flex h-14 w-full items-end">
                          <div
                            className="w-full rounded-t-xs bg-accent-solid/75 transition-all"
                            style={{ height: `${heightPct}%` }}
                          />
                        </div>
                        <span className="text-[10px] text-tertiary tabular-nums">
                          {point.month.slice(5)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Adoption Status Distribution */}
              {analytics.adoptionDistribution.length > 0 && (
                <div
                  className="space-y-2 rounded-lg border border-subtle bg-raised p-3.5"
                  data-testid="star-analytics-adoption-distribution"
                >
                  <div className="text-label font-medium text-foreground">
                    {t('starAnalytics.section-adoption-status')}
                  </div>
                  <div className="space-y-1.5">
                    {analytics.adoptionDistribution.map((item) => {
                      const statusKey = item.key as AdoptionStatus;
                      const meta = ADOPTION_STATUS_META[statusKey];
                      const pct = Math.round(item.ratio * 100);
                      return (
                        <button
                          key={statusKey}
                          type="button"
                          disabled={!onFilterByAdoptionStatus}
                          onClick={() => {
                            if (!onFilterByAdoptionStatus) return;
                            onFilterByAdoptionStatus(statusKey);
                            onOpenChange(false);
                          }}
                          className="group flex w-full items-center gap-2.5 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-fill-hover disabled:cursor-default disabled:hover:bg-transparent"
                        >
                          <span
                            className={`size-2 shrink-0 rounded-full ${meta.dotClassName}`}
                            aria-hidden="true"
                          />
                          <span className="w-24 shrink-0 truncate text-caption font-medium text-foreground">
                            {t(`adoption.status-${statusKey}`)}
                          </span>
                          <div className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-sunken">
                            <div
                              className={`h-full rounded-full transition-all ${meta.dotClassName}`}
                              style={{ width: `${Math.max(item.count > 0 ? 4 : 0, pct)}%` }}
                            />
                          </div>
                          <span className="w-16 shrink-0 text-right text-caption text-secondary tabular-nums">
                            {item.count} ({pct}%)
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Language Distribution */}
              {analytics.languages.length > 0 && (
                <div className="space-y-2 rounded-lg border border-subtle bg-raised p-3.5">
                  <div className="text-label font-medium text-foreground">
                    {t('starAnalytics.section-languages')}
                  </div>
                  <div className="space-y-1.5">
                    {analytics.languages.map((bucket) => (
                      <button
                        key={bucket.key}
                        type="button"
                        onClick={() => {
                          onFilterByLanguage(bucket.key);
                          onOpenChange(false);
                        }}
                        className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-fill-hover"
                      >
                        <span className="w-28 truncate text-label-sm text-foreground">
                          {bucket.label}
                        </span>
                        <div className="h-2 flex-1 overflow-hidden rounded-full bg-sunken">
                          <div
                            className="h-full rounded-full bg-accent-solid"
                            style={{ width: `${Math.max(4, Math.round(bucket.ratio * 100))}%` }}
                          />
                        </div>
                        <span className="w-10 text-right text-caption text-secondary tabular-nums">
                          {bucket.count}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Category Distribution */}
              {analytics.categories.length > 0 && (
                <div className="space-y-2 rounded-lg border border-subtle bg-raised p-3.5">
                  <div className="text-label font-medium text-foreground">
                    {t('starAnalytics.section-categories')}
                  </div>
                  <div className="space-y-1.5">
                    {analytics.categories.map((bucket) => (
                      <button
                        key={bucket.key}
                        type="button"
                        onClick={() => {
                          onFilterByCategory(bucket.key);
                          onOpenChange(false);
                        }}
                        className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-fill-hover"
                      >
                        <span className="w-32 truncate text-label-sm text-foreground">
                          {bucket.label}
                        </span>
                        <div className="h-2 flex-1 overflow-hidden rounded-full bg-sunken">
                          <div
                            className="h-full rounded-full bg-status-green"
                            style={{ width: `${Math.max(4, Math.round(bucket.ratio * 100))}%` }}
                          />
                        </div>
                        <span className="w-10 text-right text-caption text-secondary tabular-nums">
                          {bucket.count}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Licenses & Topics */}
              {analytics.licenses.length > 0 && (
                <div className="space-y-2 rounded-lg border border-subtle bg-raised p-3.5">
                  <div className="text-label font-medium text-foreground">
                    {t('starAnalytics.section-licenses')}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {analytics.licenses.map((bucket) => (
                      <button
                        key={bucket.key}
                        type="button"
                        onClick={() => {
                          onFilterByLicense(bucket.key);
                          onOpenChange(false);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-md border border-subtle bg-sunken px-2.5 py-1 text-caption text-foreground transition-colors hover:bg-fill-hover"
                      >
                        <span>{bucket.label}</span>
                        <span className="text-tertiary tabular-nums">{bucket.count}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {analytics.topics.length > 0 && (
                <div className="space-y-2 rounded-lg border border-subtle bg-raised p-3.5">
                  <div className="text-label font-medium text-foreground">
                    {t('starAnalytics.section-topics')}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {analytics.topics.map((bucket) => (
                      <span
                        key={bucket.key}
                        className="inline-flex items-center gap-1.5 rounded-md bg-sunken px-2 py-0.5 text-caption text-secondary"
                      >
                        <span>#{bucket.label}</span>
                        <span className="text-tertiary tabular-nums">{bucket.count}</span>
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-5">
              {/* Tombstoned / Missing Remote Repositories */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-label font-medium text-foreground">
                      {t('starAnalytics.tombstones-heading')} ({analytics.tombstones.length})
                    </h3>
                    <p className="text-caption text-secondary">
                      {t('starAnalytics.tombstones-description')}
                    </p>
                  </div>
                  {analytics.tombstones.length > 0 && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => onExportTombstones(analytics.tombstones)}
                      className="gap-1.5"
                    >
                      <Download className="size-3.5" aria-hidden="true" />
                      <span>{t('starAnalytics.export-markdown')}</span>
                    </Button>
                  )}
                </div>

                {analytics.tombstones.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-subtle p-4 text-center text-label-sm text-tertiary">
                    {t('starAnalytics.no-tombstones')}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {analytics.tombstones.map((repo) => (
                      <div
                        key={repo.id}
                        data-tombstone-repo-id={repo.id}
                        data-highlighted={highlightedRepoId === repo.id ? 'true' : undefined}
                        className={`rounded-lg border bg-raised p-3 transition-all ${
                          highlightedRepoId === repo.id
                            ? 'border-accent-solid ring-2 ring-accent-solid/30'
                            : 'border-subtle'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span
                                className="min-w-0 flex-1 truncate font-mono text-label-sm font-medium text-foreground"
                                title={repo.full_name}
                              >
                                {repo.full_name}
                              </span>
                              <Badge
                                variant="outline"
                                className={
                                  repo.star_status === 'missing_remote'
                                    ? 'shrink-0 whitespace-nowrap border-status-amber/40 bg-warning-tint/60 text-caption text-status-amber'
                                    : 'shrink-0 whitespace-nowrap text-caption'
                                }
                              >
                                {repo.star_status === 'missing_remote'
                                  ? t('starAnalytics.status-missing-remote')
                                  : t('starAnalytics.status-local-archived')}
                              </Badge>
                            </div>
                            {repo.custom_notes && (
                              <p className="mt-1 line-clamp-2 text-caption text-secondary">
                                {repo.custom_notes}
                              </p>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            {onExploreForks && (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onExploreForks(repo);
                                    }}
                                    aria-label={t('starAnalytics.explore-active-forks')}
                                    className="size-7 text-tertiary hover:bg-fill-hover hover:text-foreground"
                                    data-testid={`tombstone-explore-forks-${repo.id}`}
                                  >
                                    <GitFork className="size-3.5" aria-hidden="true" />
                                  </Button>
                                </TooltipTrigger>
                                <TooltipContent side="top">
                                  {t('starAnalytics.explore-active-forks')}
                                </TooltipContent>
                              </Tooltip>
                            )}
                            {onFindSimilar && (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onFindSimilar(repo);
                                    }}
                                    aria-label={t('starAnalytics.find-similar-repos')}
                                    className="size-7 text-tertiary hover:bg-fill-hover hover:text-foreground"
                                    data-testid={`tombstone-find-similar-${repo.id}`}
                                  >
                                    <Search className="size-3.5" aria-hidden="true" />
                                  </Button>
                                </TooltipTrigger>
                                <TooltipContent side="top">
                                  {t('starAnalytics.find-similar-repos')}
                                </TooltipContent>
                              </Tooltip>
                            )}
                            {repo.html_url && (
                              <>
                                <a
                                  href={repo.html_url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex size-7 items-center justify-center rounded-sm text-tertiary hover:bg-fill-hover hover:text-foreground"
                                  aria-label={repo.full_name}
                                >
                                  <ExternalLink className="size-3.5" aria-hidden="true" />
                                </a>
                                <span
                                  className="mx-0.5 h-4 w-px bg-subtle"
                                  aria-hidden="true"
                                  data-testid="tombstone-action-divider"
                                />
                              </>
                            )}
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              onClick={() => void handleRequestDeleteTombstone(repo)}
                              aria-label={t('starAnalytics.delete-tombstone')}
                              className="size-7 text-tertiary hover:bg-destructive-tint hover:text-destructive"
                            >
                              <Trash2 className="size-3.5" aria-hidden="true" />
                            </Button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Hygiene Candidates */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-label font-medium text-foreground">
                      {t('starAnalytics.hygiene-candidates-heading')} (
                      {analytics.hygieneCandidates.length})
                    </h3>
                    <p className="text-caption text-secondary">
                      {t('starAnalytics.hygiene-candidates-description')}
                    </p>
                  </div>
                  {analytics.hygieneCandidates.length > 0 && (
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      onClick={() => {
                        const ids = Array.from(selectedHygieneIds);
                        onOpenCleanupModal(ids.length > 0 ? ids : undefined);
                      }}
                    >
                      {selectedHygieneIds.size > 0
                        ? t('starAnalytics.open-safe-cleanup-selected', {
                            selected: selectedHygieneIds.size,
                            limit: MAX_STAR_HYGIENE_BATCH_SIZE,
                          })
                        : t('starAnalytics.open-safe-cleanup')}
                    </Button>
                  )}
                </div>

                {isDrawerAtBatchLimit && (
                  <div
                    role="status"
                    data-testid="drawer-hygiene-batch-limit-banner"
                    className="flex items-start gap-2 rounded-md border border-status-amber/40 bg-warning-tint/60 p-2.5 text-caption text-status-amber"
                  >
                    <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      {t('starAnalytics.batch-limit-reached', {
                        limit: MAX_STAR_HYGIENE_BATCH_SIZE,
                      })}
                    </span>
                  </div>
                )}

                {analytics.hygieneCandidates.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-subtle p-4 text-center text-label-sm text-tertiary">
                    {t('starAnalytics.no-hygiene-candidates')}
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {analytics.hygieneCandidates.slice(0, visibleHygieneCount).map((candidate) => {
                      const checked = selectedHygieneIds.has(candidate.repo.id);
                      const disabled = !checked && isDrawerAtBatchLimit;
                      const description = (candidate.repo.description ?? '').trim();
                      const githubUrl = resolveRepositoryGitHubUrl(candidate.repo);
                      return (
                        <div
                          key={candidate.repo.id}
                          data-testid={`hygiene-candidate-row-${candidate.repo.id}`}
                          title={
                            disabled
                              ? t('starAnalytics.batch-limit-item-disabled', {
                                  limit: MAX_STAR_HYGIENE_BATCH_SIZE,
                                })
                              : undefined
                          }
                          className={`flex items-start justify-between gap-3 rounded-lg border border-subtle bg-raised px-3 py-2.5 transition-colors ${
                            disabled ? 'opacity-60' : 'hover:bg-fill-hover'
                          }`}
                        >
                          <label
                            className={`flex min-w-0 flex-1 items-start gap-2.5 ${
                              disabled ? 'cursor-not-allowed' : 'cursor-pointer'
                            }`}
                          >
                            <Checkbox
                              checked={checked}
                              disabled={disabled}
                              onCheckedChange={() => toggleHygieneSelection(candidate.repo.id)}
                              aria-label={candidate.repo.full_name}
                              className="mt-0.5 shrink-0"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex min-w-0 items-center gap-1.5">
                                <span
                                  className="min-w-0 truncate font-mono text-label-sm font-medium text-foreground"
                                  title={candidate.repo.full_name}
                                >
                                  {candidate.repo.full_name}
                                </span>
                                {(candidate.reason === 'archived' ||
                                  candidate.reason === 'both') && (
                                  <Badge
                                    variant="outline"
                                    className="shrink-0 whitespace-nowrap border-status-amber/40 bg-warning-tint/60 text-caption text-status-amber"
                                  >
                                    {t('starAnalytics.badge-archived')}
                                  </Badge>
                                )}
                                {(candidate.reason === 'stale' || candidate.reason === 'both') && (
                                  <Badge
                                    variant="outline"
                                    className="shrink-0 whitespace-nowrap text-caption"
                                  >
                                    {t('starAnalytics.badge-stale-months', {
                                      months: candidate.monthsSincePush,
                                    })}
                                  </Badge>
                                )}
                              </div>
                              {description ? (
                                <p
                                  className="mt-1 line-clamp-2 break-words text-caption leading-relaxed text-secondary"
                                  title={description}
                                  data-testid={`hygiene-candidate-description-${candidate.repo.id}`}
                                >
                                  {description}
                                </p>
                              ) : (
                                <p
                                  className="mt-1 text-caption italic text-tertiary"
                                  data-testid={`hygiene-candidate-no-description-${candidate.repo.id}`}
                                >
                                  {t('starAnalytics.no-description')}
                                </p>
                              )}
                            </div>
                          </label>
                          {(onExploreForks || onFindSimilar || githubUrl) && (
                            <div className="flex shrink-0 items-center gap-0.5 self-start">
                              {onExploreForks && (
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onExploreForks(candidate.repo);
                                      }}
                                      aria-label={t('starAnalytics.explore-active-forks')}
                                      className="size-7 shrink-0 text-tertiary hover:bg-accent-tint/70 hover:text-accent-text"
                                      data-testid={`hygiene-explore-forks-${candidate.repo.id}`}
                                    >
                                      <GitFork className="size-3.5" aria-hidden="true" />
                                    </Button>
                                  </TooltipTrigger>
                                  <TooltipContent side="top">
                                    {t('starAnalytics.explore-active-forks')}
                                  </TooltipContent>
                                </Tooltip>
                              )}
                              {onFindSimilar && (
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onFindSimilar(candidate.repo);
                                      }}
                                      aria-label={t('starAnalytics.find-similar-repos')}
                                      className="size-7 shrink-0 text-tertiary hover:bg-accent-tint/70 hover:text-accent-text"
                                      data-testid={`hygiene-find-similar-${candidate.repo.id}`}
                                    >
                                      <Search className="size-3.5" aria-hidden="true" />
                                    </Button>
                                  </TooltipTrigger>
                                  <TooltipContent side="top">
                                    {t('starAnalytics.find-similar-repos')}
                                  </TooltipContent>
                                </Tooltip>
                              )}
                              {githubUrl && (
                                <a
                                  href={githubUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  onClick={(e) => e.stopPropagation()}
                                  title={t('starAnalytics.view-on-github')}
                                  aria-label={t('starAnalytics.view-on-github-repo', {
                                    repo: candidate.repo.full_name,
                                  })}
                                  data-testid={`hygiene-open-github-${candidate.repo.id}`}
                                  className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-tertiary transition-colors hover:bg-accent-tint/70 hover:text-accent-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                                >
                                  <ExternalLink className="size-3.5" aria-hidden="true" />
                                </a>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}

                    <div className="flex items-center justify-between pt-2 text-caption text-secondary tabular-nums">
                      <span data-testid="hygiene-shown-count">
                        {t('starAnalytics.hygiene-shown-count', {
                          shown: Math.min(visibleHygieneCount, analytics.hygieneCandidates.length),
                          total: analytics.hygieneCandidates.length,
                        })}
                      </span>
                      {visibleHygieneCount < analytics.hygieneCandidates.length && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => setVisibleHygieneCount((prev) => prev + HYGIENE_PAGE_SIZE)}
                        >
                          {t('starAnalytics.hygiene-load-more')}
                        </Button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
};

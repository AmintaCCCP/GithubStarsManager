import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  CircleCheck,
  CircleX,
  LoaderCircle,
  RotateCcw,
  ShieldAlert,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import { useT } from '../i18n/useT';
import { Modal } from './Modal';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import { Input } from './ui/input';
import type { ForkHygieneCandidate } from '../features/forks/application/forkSyncClassification';
import type {
  ForkHygieneActionMode,
  HygieneCleanupRunState,
} from '../features/forks/hooks/useForkTimelineActions';

const LONG_ERROR_THRESHOLD = 100;

export interface ForkHygieneCleanupModalProps {
  isOpen: boolean;
  onClose: () => void;
  candidates: ForkHygieneCandidate[];
  runState: HygieneCleanupRunState;
  onStartCleanup: (forkIds: number[], mode: ForkHygieneActionMode) => void;
  onCancelCleanup: () => void;
}

export const ForkHygieneCleanupModal: React.FC<ForkHygieneCleanupModalProps> = ({
  isOpen,
  onClose,
  candidates,
  runState,
  onStartCleanup,
  onCancelCleanup,
}) => {
  const t = useT('releases');
  const [mode, setMode] = useState<ForkHygieneActionMode>('archive');
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [deleteAcknowledged, setDeleteAcknowledged] = useState(false);
  const [deleteConfirmInput, setDeleteConfirmInput] = useState('');
  const [expandedErrorIds, setExpandedErrorIds] = useState<Set<number>>(new Set());

  const phase: 'preview' | 'running' | 'summary' = runState.isRunning
    ? 'running'
    : runState.items.length > 0
      ? 'summary'
      : 'preview';

  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      setExpandedErrorIds(new Set());
      return;
    }
    if (phase !== 'preview' || wasOpenRef.current) return;
    wasOpenRef.current = true;
    setMode('archive');
    setDeleteAcknowledged(false);
    setDeleteConfirmInput('');
    setSelectedIds(new Set(candidates.filter((c) => c.preselected).map((c) => c.fork.id)));
  }, [isOpen, phase, candidates]);

  useEffect(() => {
    if (!isOpen || phase !== 'preview') return;
    const validIds = new Set(candidates.map((c) => c.fork.id));
    setSelectedIds((prev) => {
      let changed = false;
      const next = new Set<number>();
      for (const id of prev) {
        if (validIds.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [isOpen, phase, candidates]);

  const selectableCandidates = useMemo(
    () => candidates.filter((c) => (mode === 'delete' ? c.canDelete : true)),
    [candidates, mode],
  );

  const effectiveSelectedIds = useMemo(() => {
    const allowed = new Set(selectableCandidates.map((c) => c.fork.id));
    return Array.from(selectedIds).filter((id) => allowed.has(id));
  }, [selectedIds, selectableCandidates]);

  const handleModeChange = (nextMode: ForkHygieneActionMode) => {
    setMode(nextMode);
    setDeleteAcknowledged(false);
    setDeleteConfirmInput('');
    if (nextMode === 'delete') {
      setSelectedIds((prev) => {
        const next = new Set<number>();
        for (const c of candidates) {
          if (c.canDelete && prev.has(c.fork.id)) {
            next.add(c.fork.id);
          }
        }
        return next;
      });
    }
  };

  const toggleItem = (forkId: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(forkId)) next.delete(forkId);
      else next.add(forkId);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (effectiveSelectedIds.length === selectableCandidates.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(selectableCandidates.map((c) => c.fork.id)));
    }
  };

  const isDeleteConfirmValid =
    mode === 'archive' ||
    (deleteAcknowledged &&
      (deleteConfirmInput.trim().toUpperCase() === 'DELETE' ||
        deleteConfirmInput.trim() === String(effectiveSelectedIds.length)));

  const canStart = effectiveSelectedIds.length > 0 && isDeleteConfirmValid;

  const successCount = runState.items.filter((i) => i.status === 'success').length;
  const failedCount = runState.items.filter((i) => i.status === 'failed').length;
  const cancelledCount = runState.items.filter((i) => i.status === 'cancelled').length;
  const hasPermissionError = runState.items.some((i) => i.permissionMissing);
  const retryIds = useMemo(
    () =>
      runState.items
        .filter((i) => i.status === 'failed' || i.status === 'cancelled')
        .map((i) => i.forkId),
    [runState.items],
  );

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      closeDisabled={phase === 'running'}
      title={t('forkHygiene.modal-title')}
      maxWidth="max-w-2xl"
      scrollable
      footer={() => (
        <div className="flex items-center justify-between gap-2">
          <div className="text-caption text-tertiary tabular-nums">
            {phase === 'preview' &&
              t('forkHygiene.selected-count', {
                selected: effectiveSelectedIds.length,
                total: selectableCandidates.length,
              })}
            {phase === 'running' &&
              t('forkHygiene.progress-count', {
                completed: runState.completedCount,
                total: runState.totalCount,
              })}
            {phase === 'summary' &&
              t('forkHygiene.summary-counts', {
                success: successCount,
                failed: failedCount,
                cancelled: cancelledCount,
              })}
          </div>
          <div className="flex items-center gap-2">
            {phase === 'preview' && (
              <>
                <Button type="button" variant="outline" onClick={onClose}>
                  {t('forkTimeline.cancel')}
                </Button>
                <Button
                  type="button"
                  variant={mode === 'delete' ? 'destructive' : 'primary'}
                  disabled={!canStart}
                  onClick={() => onStartCleanup(effectiveSelectedIds, mode)}
                  className="gap-1.5"
                >
                  {mode === 'archive' ? (
                    <Archive className="size-3.5" />
                  ) : (
                    <Trash2 className="size-3.5" />
                  )}
                  {mode === 'archive'
                    ? t('forkHygiene.confirm-archive', { count: effectiveSelectedIds.length })
                    : t('forkHygiene.confirm-delete', { count: effectiveSelectedIds.length })}
                </Button>
              </>
            )}
            {phase === 'running' && (
              <Button type="button" variant="outline" onClick={onCancelCleanup}>
                {t('common:githubStatus.cancel')}
              </Button>
            )}
            {phase === 'summary' && (
              <>
                {retryIds.length > 0 && (
                  <Button
                    type="button"
                    variant="outline"
                    data-testid="fork-hygiene-retry-btn"
                    onClick={() => onStartCleanup(retryIds, runState.mode)}
                    className="gap-1.5"
                  >
                    <RotateCcw className="size-3.5" aria-hidden="true" />
                    <span>
                      {t('repositories:forkHygiene.retry-failed-cancelled', {
                        count: retryIds.length,
                      })}
                    </span>
                  </Button>
                )}
                <Button type="button" variant="primary" onClick={onClose}>
                  {t('forkHygiene.done')}
                </Button>
              </>
            )}
          </div>
        </div>
      )}
    >
      {phase === 'preview' && (
        <div className="space-y-4">
          {/* Action Mode Switcher */}
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => handleModeChange('archive')}
              className={`rounded-lg border p-3 text-left transition-colors ${
                mode === 'archive'
                  ? 'border-accent-solid bg-accent-tint/40'
                  : 'border-subtle bg-raised hover:bg-fill-hover'
              }`}
            >
              <div className="flex items-center gap-2 text-label font-semibold text-foreground">
                <Archive className="size-4 text-accent-text" />
                <span>{t('forkHygiene.mode-archive')}</span>
                <Badge variant="default" className="ml-auto text-[10px]">
                  {t('forkHygiene.recommended')}
                </Badge>
              </div>
              <p className="mt-1 text-caption text-secondary">
                {t('forkHygiene.mode-archive-desc')}
              </p>
            </button>

            <button
              type="button"
              onClick={() => handleModeChange('delete')}
              className={`rounded-lg border p-3 text-left transition-colors ${
                mode === 'delete'
                  ? 'border-destructive bg-destructive-tint/40'
                  : 'border-subtle bg-raised hover:bg-fill-hover'
              }`}
            >
              <div className="flex items-center gap-2 text-label font-semibold text-destructive">
                <Trash2 className="size-4" />
                <span>{t('forkHygiene.mode-delete')}</span>
              </div>
              <p className="mt-1 text-caption text-secondary">
                {t('forkHygiene.mode-delete-desc')}
              </p>
            </button>
          </div>

          {/* Candidate List */}
          {candidates.length === 0 ? (
            <div className="rounded-lg border border-subtle bg-sunken p-6 text-center text-label-sm text-tertiary">
              {t('forkHygiene.no-candidates')}
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-label-sm font-medium text-foreground">
                  {t('forkHygiene.candidate-list-title', { count: candidates.length })}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={selectableCandidates.length === 0}
                  onClick={toggleSelectAll}
                  className="h-7 px-2 text-caption"
                >
                  {selectableCandidates.length > 0 &&
                  effectiveSelectedIds.length === selectableCandidates.length
                    ? t('forkHygiene.deselect-all')
                    : t('forkHygiene.select-all')}
                </Button>
              </div>

              <div className="max-h-72 overflow-y-auto rounded-lg border border-subtle bg-sunken divide-y divide-subtle">
                {candidates.map((candidate) => {
                  const disabled = mode === 'delete' && !candidate.canDelete;
                  const checked = !disabled && selectedIds.has(candidate.fork.id);
                  return (
                    <label
                      key={candidate.fork.id}
                      className={`flex items-start gap-3 px-3 py-2.5 ${
                        disabled
                          ? 'cursor-not-allowed opacity-55'
                          : 'cursor-pointer hover:bg-fill-hover'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={disabled}
                        onChange={() => toggleItem(candidate.fork.id)}
                        className="mt-1 size-4 shrink-0 accent-accent-solid"
                      />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate font-mono text-label-sm font-medium text-foreground">
                            {candidate.fork.full_name}
                          </span>
                          {candidate.reasons.includes('parent_archived') && (
                            <Badge variant="outline" className="text-[10px]">
                              {t('forkHygiene.badge-parent-archived')}
                            </Badge>
                          )}
                          {candidate.reasons.includes('stale_unmodified') && (
                            <Badge variant="secondary" className="text-[10px]">
                              {t('forkHygiene.badge-stale-days', {
                                days: candidate.daysSinceLastPush,
                              })}
                            </Badge>
                          )}
                          {candidate.hasActiveWorkflows && (
                            <Badge variant="outline" className="gap-1 text-[10px] text-warning">
                              <TriangleAlert className="size-3" />
                              {t('forkCard.risk-active-workflows')}
                            </Badge>
                          )}
                        </div>
                        {disabled && (
                          <p className="text-caption text-destructive">
                            {t('forkHygiene.delete-blocked-local-commits')}
                          </p>
                        )}
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          {/* Delete Double Confirmation */}
          {mode === 'delete' && effectiveSelectedIds.length > 0 && (
            <div className="space-y-2.5 rounded-lg border border-destructive/40 bg-destructive-tint/30 p-3.5">
              <div className="flex items-start gap-2 text-label-sm font-medium text-destructive">
                <ShieldAlert className="mt-0.5 size-4 shrink-0" />
                <span>{t('forkHygiene.delete-irreversible-warning')}</span>
              </div>
              <label className="flex items-center gap-2 text-caption text-foreground">
                <input
                  type="checkbox"
                  checked={deleteAcknowledged}
                  onChange={(e) => setDeleteAcknowledged(e.target.checked)}
                  className="size-4 accent-destructive"
                />
                <span>{t('forkHygiene.delete-acknowledge-checkbox')}</span>
              </label>
              <div className="space-y-1">
                <label
                  htmlFor="fork-hygiene-delete-confirm"
                  className="block text-caption text-secondary"
                >
                  {t('forkHygiene.delete-confirm-prompt', {
                    count: effectiveSelectedIds.length,
                  })}
                </label>
                <Input
                  id="fork-hygiene-delete-confirm"
                  value={deleteConfirmInput}
                  onChange={(e) => setDeleteConfirmInput(e.target.value)}
                  placeholder="DELETE"
                  className="h-control font-mono text-label-sm"
                />
              </div>
            </div>
          )}
        </div>
      )}

      {(phase === 'running' || phase === 'summary') && (
        <div className="space-y-3">
          {hasPermissionError && (
            <div className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning-tint p-3 text-caption text-foreground">
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
              <span>{t('forkHygiene.permission-scope-hint')}</span>
            </div>
          )}

          <div className="max-h-80 overflow-y-auto rounded-lg border border-subtle bg-sunken divide-y divide-subtle">
            {runState.items.map((item) => {
              const errorText = item.error;
              const isLongError = Boolean(
                errorText && (errorText.length > LONG_ERROR_THRESHOLD || errorText.includes('\n')),
              );
              const isExpanded = expandedErrorIds.has(item.forkId);
              return (
                <div
                  key={item.forkId}
                  className="flex items-start justify-between gap-3 px-3.5 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-mono text-label-sm text-foreground">
                      {item.fullName}
                    </div>
                    {errorText && (
                      <div className="mt-0.5 space-y-1">
                        <div
                          title={errorText}
                          data-testid={`fork-hygiene-error-${item.forkId}`}
                          className={`break-words whitespace-pre-wrap text-caption leading-relaxed text-destructive ${
                            isLongError && !isExpanded ? 'line-clamp-2' : ''
                          }`}
                        >
                          {errorText}
                        </div>
                        {isLongError && (
                          <button
                            type="button"
                            data-testid={`fork-hygiene-error-toggle-${item.forkId}`}
                            onClick={() =>
                              setExpandedErrorIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(item.forkId)) next.delete(item.forkId);
                                else next.add(item.forkId);
                                return next;
                              })
                            }
                            className="rounded-xs text-caption font-medium text-accent-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                          >
                            {isExpanded
                              ? t('repositories:forkHygiene.collapse-error')
                              : t('repositories:forkHygiene.expand-error')}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="mt-0.5 shrink-0">
                    {item.status === 'running' && (
                      <LoaderCircle className="size-4 animate-spin text-accent-text" />
                    )}
                    {item.status === 'success' && <CircleCheck className="size-4 text-success" />}
                    {item.status === 'failed' && <CircleX className="size-4 text-destructive" />}
                    {item.status === 'cancelled' && (
                      <Badge variant="outline" className="text-[10px]">
                        {t('forkHygiene.status-cancelled')}
                      </Badge>
                    )}
                    {item.status === 'pending' && (
                      <Badge variant="secondary" className="text-[10px]">
                        {t('forkHygiene.status-pending')}
                      </Badge>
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

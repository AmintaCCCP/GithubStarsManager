import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  TriangleAlert,
  CircleCheck,
  ExternalLink,
  GitCompare,
  LoaderCircle,
  ShieldCheck,
  CircleX,
  CloudCog,
} from 'lucide-react';
import { Modal } from './Modal';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import { Checkbox } from './ui/checkbox';
import { SettingsDisclosure } from './settings/SettingsPrimitives';
import { useT } from '../i18n/useT';
import {
  getBatchSyncCandidateKey,
  type SafeBatchSyncCandidate,
} from '../features/forks/application/forkSyncClassification';
import type { BatchSyncRunState } from '../features/forks/hooks/useForkTimelineActions';
import { ForkCloudSyncModal } from '../features/forks/components/ForkCloudSyncModal';
import type { ForkBatchSyncItemStatus, ForkBatchSyncTarget } from '../types';

interface ForkBatchSyncModalProps {
  isOpen: boolean;
  onClose: () => void;
  candidates: SafeBatchSyncCandidate[];
  excludedCount: number;
  batchSyncState: BatchSyncRunState;
  onStartBatchSync: (targets: ForkBatchSyncTarget[]) => void;
  onCancelBatchSync: () => void;
}

export const ForkBatchSyncModal: React.FC<ForkBatchSyncModalProps> = ({
  isOpen,
  onClose,
  candidates,
  excludedCount,
  batchSyncState,
  onStartBatchSync,
  onCancelBatchSync,
}) => {
  const t = useT('releases');
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [isCloudSyncOpen, setIsCloudSyncOpen] = useState(false);

  const isPreviewPhase = !batchSyncState.isRunning && batchSyncState.items.length === 0;
  const isSummaryPhase = !batchSyncState.isRunning && batchSyncState.items.length > 0;
  const isPreviewOpen = isOpen && isPreviewPhase;
  const wasPreviewOpenRef = useRef(false);

  useEffect(() => {
    if (!isPreviewOpen) {
      wasPreviewOpenRef.current = false;
      return;
    }
    if (!wasPreviewOpenRef.current) {
      wasPreviewOpenRef.current = true;
      setSelectedKeys(
        new Set(
          candidates
            .filter((candidate) => candidate.preselected)
            .map((candidate) =>
              getBatchSyncCandidateKey(
                candidate.fork.id,
                candidate.branch || candidate.fork.default_branch || 'main',
              ),
            ),
        ),
      );
      return;
    }
    const candidateKeys = new Set(
      candidates.map((candidate) =>
        getBatchSyncCandidateKey(
          candidate.fork.id,
          candidate.branch || candidate.fork.default_branch || 'main',
        ),
      ),
    );
    setSelectedKeys((previous) => {
      let changed = false;
      const next = new Set<string>();
      for (const key of previous) {
        if (candidateKeys.has(key)) {
          next.add(key);
        } else {
          changed = true;
        }
      }
      return changed ? next : previous;
    });
  }, [isPreviewOpen, candidates]);

  const selectedTargets = useMemo<ForkBatchSyncTarget[]>(
    () =>
      candidates
        .filter((c) =>
          selectedKeys.has(
            getBatchSyncCandidateKey(c.fork.id, c.branch || c.fork.default_branch || 'main'),
          ),
        )
        .map((c) => ({ forkId: c.fork.id, branch: c.branch || c.fork.default_branch || 'main' })),
    [candidates, selectedKeys],
  );

  const cleanCandidateKeys = useMemo(
    () =>
      candidates
        .filter((c) => c.preselected)
        .map((c) =>
          getBatchSyncCandidateKey(c.fork.id, c.branch || c.fork.default_branch || 'main'),
        ),
    [candidates],
  );

  const toggleCandidate = (candidateKey: string, checked: boolean) => {
    setSelectedKeys((previous) => {
      const next = new Set(previous);
      if (checked) next.add(candidateKey);
      else next.delete(candidateKey);
      return next;
    });
  };

  const renderItemStatusBadge = (status: ForkBatchSyncItemStatus) => {
    switch (status) {
      case 'syncing':
        return (
          <Badge variant="default" className="gap-1">
            <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
            <span>{t('forkBatchSync.outcome-syncing')}</span>
          </Badge>
        );
      case 'updated':
        return (
          <Badge variant="success" className="gap-1">
            <CircleCheck className="size-3" aria-hidden="true" />
            <span>{t('forkBatchSync.outcome-updated')}</span>
          </Badge>
        );
      case 'up_to_date':
        return <Badge variant="success">{t('forkBatchSync.outcome-up-to-date')}</Badge>;
      case 'conflict':
        return (
          <Badge variant="destructive" className="gap-1">
            <CircleX className="size-3" aria-hidden="true" />
            <span>{t('forkBatchSync.outcome-conflict')}</span>
          </Badge>
        );
      case 'failed':
        return (
          <Badge variant="destructive" className="gap-1">
            <CircleX className="size-3" aria-hidden="true" />
            <span>{t('forkBatchSync.outcome-failed')}</span>
          </Badge>
        );
      case 'cancelled':
        return <Badge variant="secondary">{t('forkBatchSync.outcome-cancelled')}</Badge>;
      default:
        return <Badge variant="secondary">{t('forkBatchSync.outcome-pending')}</Badge>;
    }
  };

  const summaryCounts = useMemo(() => {
    const counts = {
      updated: 0,
      up_to_date: 0,
      conflict: 0,
      failed: 0,
      cancelled: 0,
    };
    for (const item of batchSyncState.items) {
      if (item.status === 'updated') counts.updated += 1;
      else if (item.status === 'up_to_date') counts.up_to_date += 1;
      else if (item.status === 'conflict') counts.conflict += 1;
      else if (item.status === 'failed') counts.failed += 1;
      else if (item.status === 'cancelled') counts.cancelled += 1;
    }
    return counts;
  }, [batchSyncState.items]);

  const candidateForks = useMemo(() => candidates.map((candidate) => candidate.fork), [candidates]);
  const selectedForkIds = useMemo(
    () => Array.from(new Set(selectedTargets.map((target) => target.forkId))),
    [selectedTargets],
  );

  const footer = isPreviewPhase ? (
    <div className="flex items-center justify-between gap-2">
      <span className="text-label-sm text-secondary tabular-nums">
        {t('forkBatchSync.selected-count', {
          selected: selectedTargets.length,
          total: candidates.length,
        })}
      </span>
      <div className="flex items-center gap-2">
        <Button type="button" variant="outline" onClick={onClose}>
          {t('forkTimeline.cancel')}
        </Button>
        <Button
          type="button"
          variant="primary"
          disabled={selectedTargets.length === 0}
          onClick={() => onStartBatchSync(selectedTargets)}
        >
          {t('forkBatchSync.confirm-sync', { count: selectedTargets.length })}
        </Button>
      </div>
    </div>
  ) : batchSyncState.isRunning ? (
    <div className="flex items-center justify-between gap-2">
      <span className="text-label-sm text-secondary tabular-nums">
        {t('forkBatchSync.progress', {
          completed: batchSyncState.completedCount,
          total: batchSyncState.totalCount,
        })}
      </span>
      <Button type="button" variant="outline" onClick={onCancelBatchSync}>
        {t('forkBatchSync.cancel-run')}
      </Button>
    </div>
  ) : (
    <div className="flex justify-end">
      <Button type="button" variant="primary" onClick={onClose}>
        {t('forkBatchSync.close')}
      </Button>
    </div>
  );

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={t('forkBatchSync.title')}
      maxWidth="max-w-2xl"
      closeDisabled={batchSyncState.isRunning}
      scrollable
      footer={footer}
    >
      {isPreviewPhase ? (
        <div className="space-y-4">
          <div className="ui-inset-surface p-3 text-label-sm text-secondary space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-medium text-foreground">
                <ShieldCheck className="size-4 text-accent-text shrink-0" aria-hidden="true" />
                <span>{t('forkBatchSync.safety-notice')}</span>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="batch-sync-cloud-sync-btn"
                onClick={() => setIsCloudSyncOpen(true)}
                className="h-7 shrink-0 gap-1.5 px-2.5 text-caption"
              >
                <CloudCog className="size-3.5" aria-hidden="true" />
                <span>{t('services:forkCloudSync.batch-modal-entry')}</span>
              </Button>
            </div>
            {excludedCount > 0 && (
              <p className="text-tertiary">
                {t('forkBatchSync.excluded-notice', { count: excludedCount })}
              </p>
            )}
          </div>

          <SettingsDisclosure title={t('forkBatchSync.how-safe-sync-works')}>
            <p>{t('forkBatchSync.technical-explanation')}</p>
          </SettingsDisclosure>

          {candidates.length === 0 ? (
            <div className="py-8 text-center text-label text-secondary">
              {t('forkBatchSync.no-eligible-forks')}
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setSelectedKeys(new Set(cleanCandidateKeys))}
                >
                  {t('forkBatchSync.select-clean')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    setSelectedKeys(
                      new Set(
                        candidates.map((c) =>
                          getBatchSyncCandidateKey(
                            c.fork.id,
                            c.branch || c.fork.default_branch || 'main',
                          ),
                        ),
                      ),
                    )
                  }
                >
                  {t('forkBatchSync.select-all')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setSelectedKeys(new Set())}
                >
                  {t('forkBatchSync.clear-selection')}
                </Button>
              </div>

              <div className="ui-inset-surface divide-y divide-subtle">
                {candidates.map(({ fork, branch: rawBranch, isDefaultBranch, syncResult }) => {
                  const defaultBranch = fork.default_branch || 'main';
                  const branch = rawBranch || defaultBranch;
                  const isDefault = isDefaultBranch ?? branch === defaultBranch;
                  const candidateKey = getBatchSyncCandidateKey(fork.id, branch);
                  const checkboxId = `batch-fork-${fork.id}-${branch}`;
                  const isChecked = selectedKeys.has(candidateKey);
                  const { riskSignals } = syncResult;
                  return (
                    <div key={candidateKey} className="flex items-start gap-3 px-3.5 py-3">
                      <Checkbox
                        id={checkboxId}
                        checked={isChecked}
                        onCheckedChange={(checked) =>
                          toggleCandidate(candidateKey, checked === true)
                        }
                        aria-label={isDefault ? fork.full_name : `${fork.full_name} (${branch})`}
                        className="mt-0.5"
                      />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <label
                            htmlFor={checkboxId}
                            className="font-mono text-label font-medium text-foreground cursor-pointer truncate"
                          >
                            {fork.full_name}
                          </label>
                          <Badge
                            variant={isDefault ? 'secondary' : 'outline'}
                            className="font-mono"
                          >
                            {branch}
                          </Badge>
                          <Badge variant="default" className="tabular-nums">
                            {t('forkCard.commits-behind', { count: syncResult.behindBy })}
                          </Badge>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {riskSignals.highDeletionRisk && (
                            <Badge variant="destructive" className="gap-1">
                              <TriangleAlert className="size-3" aria-hidden="true" />
                              <span>
                                {t('forkCard.risk-high-deletions', {
                                  count: riskSignals.removedFilesCount,
                                })}
                              </span>
                            </Badge>
                          )}
                          {riskSignals.workflowFilesChanged && (
                            <Badge variant="outline" className="gap-1">
                              <TriangleAlert className="size-3" aria-hidden="true" />
                              <span>{t('forkCard.risk-workflow-changes')}</span>
                            </Badge>
                          )}
                          {riskSignals.hasActiveWorkflows && (
                            <Badge variant="outline">{t('forkCard.risk-active-workflows')}</Badge>
                          )}
                          {syncResult.compareUrl && (
                            <a
                              href={syncResult.compareUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-label-sm text-accent-text hover:underline"
                            >
                              <GitCompare className="size-3" aria-hidden="true" />
                              <span>{t('forkCard.compare-changes')}</span>
                              <ExternalLink className="size-3" aria-hidden="true" />
                            </a>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {isSummaryPhase && (
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="success">
                {t('forkBatchSync.summary-updated', { count: summaryCounts.updated })}
              </Badge>
              {summaryCounts.up_to_date > 0 && (
                <Badge variant="secondary">
                  {t('forkBatchSync.summary-up-to-date', { count: summaryCounts.up_to_date })}
                </Badge>
              )}
              {summaryCounts.conflict > 0 && (
                <Badge variant="destructive">
                  {t('forkBatchSync.summary-conflict', { count: summaryCounts.conflict })}
                </Badge>
              )}
              {summaryCounts.failed > 0 && (
                <Badge variant="destructive">
                  {t('forkBatchSync.summary-failed', { count: summaryCounts.failed })}
                </Badge>
              )}
              {summaryCounts.cancelled > 0 && (
                <Badge variant="secondary">
                  {t('forkBatchSync.summary-cancelled', { count: summaryCounts.cancelled })}
                </Badge>
              )}
            </div>
          )}

          <div className="ui-inset-surface divide-y divide-subtle">
            {batchSyncState.items.map((item) => (
              <div
                key={`${item.forkId}:${item.branch}`}
                className="flex items-center justify-between gap-3 px-3.5 py-2.5"
              >
                <div className="min-w-0 flex-1">
                  <p className="font-mono text-label text-foreground truncate">{item.fullName}</p>
                  <p className="text-label-sm text-tertiary font-mono truncate">
                    {item.branch}
                    {item.error ? ` · ${item.error}` : ''}
                  </p>
                </div>
                {renderItemStatusBadge(item.status)}
              </div>
            ))}
          </div>
        </div>
      )}
      {isCloudSyncOpen && (
        <ForkCloudSyncModal
          isOpen={isCloudSyncOpen}
          onClose={() => setIsCloudSyncOpen(false)}
          initialMode="batch"
          availableForks={candidateForks}
          preselectedForkIds={selectedForkIds.length > 0 ? selectedForkIds : undefined}
        />
      )}
    </Modal>
  );
};

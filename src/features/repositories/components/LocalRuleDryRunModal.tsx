import React, { useMemo } from 'react';
import { ArrowRight, CircleCheck, Lock, Bell } from 'lucide-react';
import type { Category } from '../../../types';
import type { LocalRuleDryRunSummary } from '../../../types/localRule';
import { useT } from '../../../i18n/useT';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../components/ui/dialog';
import { Button } from '../../../components/ui/button';

export interface LocalRuleDryRunModalProps {
  isOpen: boolean;
  onClose: () => void;
  summary: LocalRuleDryRunSummary | null;
  categories: Category[];
  onApply: () => void;
}

export const LocalRuleDryRunModal: React.FC<LocalRuleDryRunModalProps> = ({
  isOpen,
  onClose,
  summary,
  categories,
  onApply,
}) => {
  const t = useT('repositories');

  const categoryNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const cat of categories) {
      map.set(cat.id, cat.name);
    }
    return map;
  }, [categories]);

  const changedItems = useMemo(
    () => (summary?.diffs ?? []).filter((item) => item.hasAnyChange),
    [summary],
  );

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-3xl" data-testid="local-rule-dry-run-modal">
        <DialogHeader>
          <DialogTitle>{t('localRules.dry-run-title')}</DialogTitle>
        </DialogHeader>

        {summary && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-subtle bg-paper px-3 py-2 text-caption text-secondary">
              <span>
                {t('localRules.dry-run-stats', {
                  evaluated: summary.evaluatedCount,
                  matched: summary.matchedCount,
                  changed: summary.changedCount,
                })}
              </span>
              {summary.lockedSkippedCount > 0 && (
                <span className="inline-flex items-center gap-1 text-warning">
                  <Lock className="size-3" aria-hidden="true" />
                  {t('localRules.dry-run-skipped-locked', {
                    count: summary.lockedSkippedCount,
                  })}
                </span>
              )}
            </div>

            {changedItems.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-lg border border-subtle bg-paper py-10 text-center">
                <CircleCheck className="mb-2 size-8 text-tertiary" aria-hidden="true" />
                <p className="text-body-sm font-medium text-foreground">
                  {t('localRules.dry-run-empty')}
                </p>
              </div>
            ) : (
              <div className="max-h-[54vh] divide-y divide-subtle overflow-y-auto rounded-lg border border-subtle bg-paper">
                {changedItems.slice(0, 120).map((item) => {
                  const prevCat = item.oldCategory
                    ? (categoryNameById.get(item.oldCategory) ?? item.oldCategory)
                    : t('localRules.uncategorized');
                  const nextCat = item.newCategory
                    ? (categoryNameById.get(item.newCategory) ?? item.newCategory)
                    : t('localRules.uncategorized');

                  return (
                    <div
                      key={item.repoId}
                      className="flex flex-col gap-1.5 px-3 py-2.5 text-caption"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium text-foreground">
                          {item.repoFullName}
                        </span>
                        <span className="shrink-0 rounded bg-sunken px-1.5 py-0.5 text-[11px] text-secondary">
                          {item.matchedRuleNames.join(', ')}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-secondary">
                        {item.categoryChanged && (
                          <span className="inline-flex items-center gap-1">
                            <span className="rounded bg-sunken px-1.5 py-0.5">{prevCat}</span>
                            <ArrowRight className="size-3 text-tertiary" aria-hidden="true" />
                            <span className="rounded bg-accent-tint px-1.5 py-0.5 font-medium text-accent-text">
                              {nextCat}
                            </span>
                          </span>
                        )}
                        {item.addedTags.length > 0 && (
                          <span className="rounded bg-success-tint px-1.5 py-0.5 text-success">
                            +{item.addedTags.map((tag) => `#${tag}`).join(' ')}
                          </span>
                        )}
                        {item.willLockCategory && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-warning-tint px-1.5 py-0.5 text-warning">
                            <Lock className="size-3" aria-hidden="true" />
                            {t('localRules.badge-lock')}
                          </span>
                        )}
                        {item.willSubscribeRelease && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-accent-tint px-1.5 py-0.5 text-accent-text">
                            <Bell className="size-3" aria-hidden="true" />
                            {t('localRules.badge-subscribe')}
                          </span>
                        )}
                        {item.adoptionStatusChanged && item.newAdoptionStatus && (
                          <span className="inline-flex items-center gap-1">
                            <span className="rounded bg-sunken px-1.5 py-0.5">
                              {t(`adoption.status-${item.oldAdoptionStatus ?? 'inbox'}`)}
                            </span>
                            <ArrowRight className="size-3 text-tertiary" aria-hidden="true" />
                            <span className="rounded bg-accent-tint px-1.5 py-0.5 font-medium text-accent-text">
                              {t(`adoption.status-${item.newAdoptionStatus}`)}
                            </span>
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
                {changedItems.length > 120 && (
                  <div className="px-3 py-2 text-center text-caption text-tertiary">
                    {t('localRules.dry-run-truncated', {
                      shown: 120,
                      total: changedItems.length,
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {t('localRules.cancel')}
          </Button>
          <Button
            type="button"
            variant="primary"
            disabled={!summary || summary.changedCount === 0}
            onClick={() => {
              onApply();
              onClose();
            }}
            data-testid="local-rule-apply-btn"
          >
            {t('localRules.apply-changes', { count: summary?.changedCount ?? 0 })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

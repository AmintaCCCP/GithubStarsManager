import { useCallback, useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useT } from '../../../i18n/useT';
import { useAppStore } from '../../../store/useAppStore';
import { useDialog } from '../../../hooks/useDialog';
import { forceSyncToBackend } from '../../../services/autoSync';
import { buildAiBatchCommitPlan } from '../application/aiBatchReview';

export function useAiBatchReview() {
  const {
    repositories,
    aiBatchDrafts,
    aiBatchReviewOpen,
    aiBatchUndoHistory,
    setAiBatchDrafts,
    setAiBatchReviewOpen,
    updateAiBatchDraft,
    toggleAllAiBatchDrafts,
    commitAiBatchReview,
    undoLastAiBatchReview,
  } = useAppStore(
    useShallow((state) => ({
      repositories: state.repositories ?? [],
      aiBatchDrafts: state.aiBatchDrafts ?? [],
      aiBatchReviewOpen: state.aiBatchReviewOpen ?? false,
      aiBatchUndoHistory: state.aiBatchUndoHistory ?? [],
      setAiBatchDrafts: state.setAiBatchDrafts,
      setAiBatchReviewOpen: state.setAiBatchReviewOpen,
      updateAiBatchDraft: state.updateAiBatchDraft,
      toggleAllAiBatchDrafts: state.toggleAllAiBatchDrafts,
      commitAiBatchReview: state.commitAiBatchReview,
      undoLastAiBatchReview: state.undoLastAiBatchReview,
    })),
  );

  const t = useT('ai');
  const { confirm, toast, toastUndo } = useDialog();
  const [isApplying, setIsApplying] = useState(false);
  const isApplyingRef = useRef(false);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const isAccountChanged = useCallback(
    (startUserId: number | null) => (useAppStore.getState().user?.id ?? null) !== startUserId,
    [],
  );

  const undoLatestBatch = useCallback(async () => {
    if (isApplyingRef.current) return false;
    const startUserId = useAppStore.getState().user?.id ?? null;
    const restored = undoLastAiBatchReview();
    if (!restored) return false;
    let syncFailed = false;
    try {
      await forceSyncToBackend({ reportFailures: true });
    } catch {
      syncFailed = true;
    }
    if (isAccountChanged(startUserId)) return true;
    if (syncFailed) {
      toast(
        t('repositories:useSearchActions.sync-failed-please-check-your-network-connection'),
        'warning',
      );
    } else {
      toast(t('aiBatchReview.undo-success', { count: restored.affectedCount }), 'success');
    }
    return true;
  }, [isAccountChanged, t, toast, undoLastAiBatchReview]);

  const applySelectedDrafts = useCallback(async () => {
    if (isApplyingRef.current) return false;
    const startUserId = useAppStore.getState().user?.id ?? null;
    const plan = buildAiBatchCommitPlan(aiBatchDrafts, repositories);
    if (plan.patches.length === 0) {
      toast(t('aiBatchReview.no-selected-items'), 'warning');
      return false;
    }

    isApplyingRef.current = true;
    setIsApplying(true);
    try {
      // Closing the sheet inside commitAiBatchReview unmounts this hook instance
      // while forceSyncToBackend is still pending; guard root toasts by live account id.
      commitAiBatchReview(plan.patches, plan.snapshot);
      let syncFailed = false;
      try {
        await forceSyncToBackend({ reportFailures: true });
      } catch {
        syncFailed = true;
      }
      if (isAccountChanged(startUserId)) return true;
      if (syncFailed) {
        toastUndo(
          t('repositories:useSearchActions.sync-failed-please-check-your-network-connection'),
          () => {
            void undoLatestBatch();
          },
          {
            type: 'warning',
            undoLabel: t('aiBatchReview.undo-action'),
            duration: 8000,
          },
        );
      } else {
        toastUndo(
          t('aiBatchReview.apply-success', { count: plan.patches.length }),
          () => {
            void undoLatestBatch();
          },
          {
            undoLabel: t('aiBatchReview.undo-action'),
            duration: 8000,
          },
        );
      }
      return true;
    } finally {
      isApplyingRef.current = false;
      if (isMountedRef.current) {
        setIsApplying(false);
      }
    }
  }, [
    aiBatchDrafts,
    commitAiBatchReview,
    isAccountChanged,
    repositories,
    t,
    toast,
    toastUndo,
    undoLatestBatch,
  ]);

  const discardDrafts = useCallback(async () => {
    if (isApplyingRef.current) return false;
    const totalCount = aiBatchDrafts.length;
    if (totalCount === 0) {
      setAiBatchReviewOpen(false);
      return true;
    }
    const overriddenCount = aiBatchDrafts.filter(
      (item) =>
        !item.failed &&
        !item.categoryLocked &&
        (item.selectedCategory ?? null) !== (item.suggestedCategory ?? null),
    ).length;

    const confirmed = await confirm(
      t('repositories:aiBatchReview.discard-confirm-title'),
      overriddenCount > 0
        ? t('repositories:aiBatchReview.discard-confirm-message-with-overrides', {
            count: totalCount,
            overrideCount: overriddenCount,
          })
        : t('repositories:aiBatchReview.discard-confirm-message', { count: totalCount }),
      {
        type: 'danger',
        confirmText: t('repositories:aiBatchReview.discard-confirm-action'),
        cancelText: t('repositories:aiBatchReview.discard-cancel-action'),
      },
    );
    if (!confirmed) return false;

    setAiBatchDrafts([]);
    setAiBatchReviewOpen(false);
    return true;
  }, [aiBatchDrafts, confirm, setAiBatchDrafts, setAiBatchReviewOpen, t]);

  return {
    drafts: aiBatchDrafts,
    isOpen: aiBatchReviewOpen,
    setOpen: setAiBatchReviewOpen,
    undoHistory: aiBatchUndoHistory,
    hasUndoAvailable: aiBatchUndoHistory.length > 0,
    isApplying,
    updateDraft: updateAiBatchDraft,
    toggleAllDrafts: toggleAllAiBatchDrafts,
    applySelectedDrafts,
    undoLatestBatch,
    discardDrafts,
  };
}

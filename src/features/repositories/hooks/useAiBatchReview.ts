import { useCallback, useState } from 'react';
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
  const { toast, toastUndo } = useDialog();
  const [isApplying, setIsApplying] = useState(false);

  const undoLatestBatch = useCallback(async () => {
    const restored = undoLastAiBatchReview();
    if (!restored) return false;
    await Promise.resolve(forceSyncToBackend()).catch(() => undefined);
    toast(t('aiBatchReview.undo-success', { count: restored.affectedCount }), 'success');
    return true;
  }, [t, toast, undoLastAiBatchReview]);

  const applySelectedDrafts = useCallback(async () => {
    if (isApplying) return false;
    const plan = buildAiBatchCommitPlan(aiBatchDrafts, repositories);
    if (plan.patches.length === 0) {
      toast(t('aiBatchReview.no-selected-items'), 'warning');
      return false;
    }

    setIsApplying(true);
    try {
      commitAiBatchReview(plan.patches, plan.snapshot);
      await Promise.resolve(forceSyncToBackend()).catch(() => undefined);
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
      return true;
    } finally {
      setIsApplying(false);
    }
  }, [
    aiBatchDrafts,
    commitAiBatchReview,
    isApplying,
    repositories,
    t,
    toast,
    toastUndo,
    undoLatestBatch,
  ]);

  const discardDrafts = useCallback(() => {
    setAiBatchDrafts([]);
    setAiBatchReviewOpen(false);
  }, [setAiBatchDrafts, setAiBatchReviewOpen]);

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

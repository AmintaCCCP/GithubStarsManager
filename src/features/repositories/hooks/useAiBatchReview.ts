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
    userId,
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
      userId: state.user?.id ?? null,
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
  const isApplyingRef = useRef(false);
  const isMountedRef = useRef(true);
  const userIdRef = useRef(userId);
  userIdRef.current = userId;

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const isStale = useCallback(
    (startUserId: number | null) => !isMountedRef.current || userIdRef.current !== startUserId,
    [],
  );

  const undoLatestBatch = useCallback(async () => {
    if (isApplyingRef.current) return false;
    const startUserId = userIdRef.current;
    const restored = undoLastAiBatchReview();
    if (!restored) return false;
    let syncFailed = false;
    try {
      await forceSyncToBackend({ reportFailures: true });
    } catch {
      syncFailed = true;
    }
    if (isStale(startUserId)) return true;
    if (syncFailed) {
      toast(
        t('repositories:useSearchActions.sync-failed-please-check-your-network-connection'),
        'warning',
      );
    } else {
      toast(t('aiBatchReview.undo-success', { count: restored.affectedCount }), 'success');
    }
    return true;
  }, [isStale, t, toast, undoLastAiBatchReview]);

  const applySelectedDrafts = useCallback(async () => {
    if (isApplyingRef.current) return false;
    const startUserId = userIdRef.current;
    const plan = buildAiBatchCommitPlan(aiBatchDrafts, repositories);
    if (plan.patches.length === 0) {
      toast(t('aiBatchReview.no-selected-items'), 'warning');
      return false;
    }

    isApplyingRef.current = true;
    setIsApplying(true);
    try {
      commitAiBatchReview(plan.patches, plan.snapshot);
      let syncFailed = false;
      try {
        await forceSyncToBackend({ reportFailures: true });
      } catch {
        syncFailed = true;
      }
      if (isStale(startUserId)) return true;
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
    isStale,
    repositories,
    t,
    toast,
    toastUndo,
    undoLatestBatch,
  ]);

  const discardDrafts = useCallback(() => {
    if (isApplyingRef.current) return;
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

import { useCallback, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../../../store/useAppStore';
import { createGitHubApiService } from '../../../services/githubApiFactory';
import { forceSyncToBackend } from '../../../services/autoSync';
import { formatTombstoneNotesMarkdown } from '../application/starAnalytics';
import type { Repository } from '../../../types';

export const MAX_STAR_HYGIENE_BATCH_SIZE = 100;

export type StarHygieneItemStatus = 'pending' | 'running' | 'success' | 'failed' | 'cancelled';

export interface StarHygieneRunItem {
  repoId: number;
  fullName: string;
  status: StarHygieneItemStatus;
  preservedLocally: boolean;
  errorReason?: string;
}

export interface StarHygieneCleanupRunState {
  isRunning: boolean;
  preserveLocalNotes: boolean;
  completedCount: number;
  totalCount: number;
  items: StarHygieneRunItem[];
}

const INITIAL_RUN_STATE: StarHygieneCleanupRunState = {
  isRunning: false,
  preserveLocalNotes: true,
  completedCount: 0,
  totalCount: 0,
  items: [],
};

export function useStarHygieneCleanup() {
  const { repositories, githubToken, updateRepository, deleteRepositories } = useAppStore(
    useShallow((state) => ({
      repositories: state.repositories,
      githubToken: state.githubToken,
      updateRepository: state.updateRepository,
      deleteRepositories: state.deleteRepositories,
    })),
  );

  const [runState, setRunState] = useState<StarHygieneCleanupRunState>(INITIAL_RUN_STATE);
  const cancelRequestedRef = useRef(false);

  const resetRunState = useCallback(() => {
    cancelRequestedRef.current = false;
    setRunState(INITIAL_RUN_STATE);
  }, []);

  const cancelCleanup = useCallback(() => {
    cancelRequestedRef.current = true;
  }, []);

  const startCleanup = useCallback(
    async (repoIds: number[], preserveLocalNotes: boolean) => {
      if (!githubToken) return;
      const cappedIds = repoIds.slice(0, MAX_STAR_HYGIENE_BATCH_SIZE);
      const repoMap = new Map(repositories.map((repo) => [repo.id, repo]));
      const targets = cappedIds
        .map((id) => repoMap.get(id))
        .filter((repo): repo is Repository => Boolean(repo));

      if (targets.length === 0) return;

      cancelRequestedRef.current = false;
      const initialItems: StarHygieneRunItem[] = targets.map((repo) => ({
        repoId: repo.id,
        fullName: repo.full_name,
        status: 'pending',
        preservedLocally: preserveLocalNotes,
      }));

      setRunState({
        isRunning: true,
        preserveLocalNotes,
        completedCount: 0,
        totalCount: targets.length,
        items: initialItems,
      });

      const githubApi = createGitHubApiService(githubToken);
      const results = [...initialItems];
      const archivedRepos: Repository[] = [];
      const deleteIds: number[] = [];
      const nowIso = new Date().toISOString();
      let completedCount = 0;

      for (let idx = 0; idx < targets.length; idx += 1) {
        const repo = targets[idx];

        if (cancelRequestedRef.current) {
          for (let rest = idx; rest < targets.length; rest += 1) {
            results[rest] = { ...results[rest], status: 'cancelled' };
          }
          setRunState({
            isRunning: false,
            preserveLocalNotes,
            completedCount,
            totalCount: targets.length,
            items: [...results],
          });
          break;
        }

        results[idx] = { ...results[idx], status: 'running' };
        setRunState({
          isRunning: true,
          preserveLocalNotes,
          completedCount,
          totalCount: targets.length,
          items: [...results],
        });

        try {
          const [owner, repoName] = repo.full_name.split('/');
          if (!owner || !repoName) {
            throw new Error(`Invalid repository name: ${repo.full_name}`);
          }
          await githubApi.unstarRepository(owner, repoName);

          results[idx] = { ...results[idx], status: 'success' };
          if (preserveLocalNotes) {
            archivedRepos.push({
              ...repo,
              star_status: 'local_archived_unstarred',
              tombstoned_at: nowIso,
              tombstone_reason: 'manual_unstar',
            });
          } else {
            deleteIds.push(repo.id);
          }
        } catch (error) {
          results[idx] = {
            ...results[idx],
            status: 'failed',
            errorReason: error instanceof Error ? error.message : String(error),
          };
        }

        completedCount += 1;
        setRunState({
          isRunning: true,
          preserveLocalNotes,
          completedCount,
          totalCount: targets.length,
          items: [...results],
        });
      }

      for (const archivedRepo of archivedRepos) {
        updateRepository(archivedRepo);
      }
      if (deleteIds.length > 0) {
        deleteRepositories(deleteIds);
      }
      if (archivedRepos.length > 0 || deleteIds.length > 0) {
        try {
          await forceSyncToBackend();
        } catch {
          // Best-effort backend sync; local state already reflects the cleanup.
        }
      }

      setRunState({
        isRunning: false,
        preserveLocalNotes,
        completedCount,
        totalCount: targets.length,
        items: [...results],
      });
    },
    [deleteRepositories, githubToken, repositories, updateRepository],
  );

  const removeTombstonesPermanently = useCallback(
    async (repoIds: number[]) => {
      if (repoIds.length === 0) return;
      deleteRepositories(repoIds);
      try {
        await forceSyncToBackend();
      } catch {
        // Best-effort backend sync.
      }
    },
    [deleteRepositories],
  );

  const exportTombstonesMarkdown = useCallback((tombstones: readonly Repository[]) => {
    if (tombstones.length === 0) return;
    const markdown = formatTombstoneNotesMarkdown(tombstones);
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `archived-stars-notes-${new Date().toISOString().slice(0, 10)}.md`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }, []);

  return {
    runState,
    startCleanup,
    cancelCleanup,
    resetRunState,
    removeTombstonesPermanently,
    exportTombstonesMarkdown,
  };
}

import { useT } from '../../../i18n/useT';
import { useCallback, useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { Category, Repository } from '../../../types';
import { useAppStore } from '../../../store/useAppStore';
import { useDialog } from '../../../hooks/useDialog';
import {
  aiAnalysisJobController,
  useAIAnalysisJobs,
  type RepositoryAnalysisApplyMode,
  type RepositoryAnalysisScope,
} from '../../../hooks/aiAnalysisJobController';
import { useAIConfigStatus } from '../../../hooks/useAIConfigStatus';
import type { AIConfigStatus } from '../../../utils/configGuards';

export type { RepositoryAnalysisApplyMode, RepositoryAnalysisScope };

interface UseRepositoryAnalysisJobOptions {
  allCategories: Category[];
}

interface RunRepositoryAnalysisOptions {
  repositories: Repository[];
  scope: RepositoryAnalysisScope;
  syncOnComplete: boolean;
  applyMode?: RepositoryAnalysisApplyMode;
}

export interface RepositoryAnalysisJob {
  run: (options: RunRepositoryAnalysisOptions) => Promise<boolean>;
  pause: () => void;
  resume: () => void;
  requestStop: () => Promise<boolean>;
  isRunning: boolean;
  isPaused: boolean;
  progress: { current: number; total: number };
  aiConfigStatus?: AIConfigStatus;
}

/**
 * Facade over the app-scoped repository batch-analysis job controller.
 * Job execution, pause/resume, stop confirmation, and foreground guard
 * lifecycles live at app scope so switching views never aborts an active run.
 */
export const useRepositoryAnalysisJob = ({
  allCategories,
}: UseRepositoryAnalysisJobOptions): RepositoryAnalysisJob => {
  const {
    githubToken,
    aiConfigs,
    activeAIConfig,
    language,
    updateRepository,
    setLoading,
    setAnalysisProgress,
  } = useAppStore(
    useShallow((state) => ({
      githubToken: state.githubToken,
      aiConfigs: state.aiConfigs,
      activeAIConfig: state.activeAIConfig,
      language: state.language,
      updateRepository: state.updateRepository,
      setLoading: state.setLoading,
      setAnalysisProgress: state.setAnalysisProgress,
    })),
  );

  const { toast, confirm } = useDialog();
  const t = useT('repositories');
  const { repositories: jobState } = useAIAnalysisJobs();

  const pause = useCallback(() => {
    aiAnalysisJobController.pauseJob('repositories');
  }, []);

  const resume = useCallback(() => {
    aiAnalysisJobController.resumeJob('repositories');
  }, []);

  const requestStop = useCallback(
    async () =>
      aiAnalysisJobController.requestStopJob('repositories', confirm, {
        title: t('useRepositoryAnalysisJob.stop-ai-analysis'),
        message: t('useRepositoryAnalysisJob.are-you-sure-you-want-to-stop-ai-analysis-analyz'),
      }),
    [confirm, t],
  );

  const run = useCallback(
    async ({ repositories, scope, syncOnComplete, applyMode }: RunRepositoryAnalysisOptions) =>
      aiAnalysisJobController.runRepositoryJob({
        repositories,
        scope,
        syncOnComplete,
        applyMode,
        allCategories,
        githubToken,
        aiConfigs,
        activeAIConfig,
        language,
        updateRepository,
        setLoading,
        setAnalysisProgress,
        toast,
        confirm,
        tRepo: t,
      }),
    [
      aiConfigs,
      activeAIConfig,
      allCategories,
      confirm,
      githubToken,
      language,
      setAnalysisProgress,
      setLoading,
      t,
      toast,
      updateRepository,
    ],
  );

  const aiConfigStatus = useAIConfigStatus();

  return useMemo(
    () => ({
      run,
      pause,
      resume,
      requestStop,
      isRunning: jobState.isRunning,
      isPaused: jobState.isPaused,
      progress: jobState.progress,
      aiConfigStatus,
    }),
    [
      aiConfigStatus,
      jobState.isPaused,
      jobState.isRunning,
      jobState.progress,
      pause,
      requestStop,
      resume,
      run,
    ],
  );
};

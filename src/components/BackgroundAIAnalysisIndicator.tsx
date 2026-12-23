import React from 'react';
import { Pause, Play, Sparkles, Square } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useT } from '../i18n/useT';
import { useAppStore } from '../store/useAppStore';
import { useDialog } from '../hooks/useDialog';
import {
  aiAnalysisJobController,
  useAIAnalysisJobs,
  type AIAnalysisJobSnapshot,
} from '../hooks/aiAnalysisJobController';

const BackgroundAIAnalysisCard: React.FC<{
  job: AIAnalysisJobSnapshot;
  onReturn: () => void;
  showReturn: boolean;
}> = ({ job, onReturn, showReturn }) => {
  const t = useT('app');
  const { confirm } = useDialog();

  const originLabel = t(`header.menu-${job.originView}`);
  const title = t('aiAnalysisOverlay.title', { view: originLabel });
  const returnLabel = t('aiAnalysisOverlay.return-to-view', { view: originLabel });
  const percent = job.progress.total > 0
    ? Math.min(100, Math.round((job.progress.current / job.progress.total) * 100))
    : 0;

  const statusText = job.isPaused
    ? (job.currentItemLabel
      ? t('aiAnalysisOverlay.paused-at-repo', { repo: job.currentItemLabel })
      : t('aiAnalysisOverlay.paused'))
    : (job.currentItemLabel
      ? t('aiAnalysisOverlay.analyzing-repo', { repo: job.currentItemLabel })
      : t('aiAnalysisOverlay.analyzing'));

  const handleTogglePause = () => {
    if (job.isPaused) {
      aiAnalysisJobController.resumeJob(job.kind);
    } else {
      aiAnalysisJobController.pauseJob(job.kind);
    }
  };

  const handleStop = () => {
    void aiAnalysisJobController.requestStopJob(job.kind, confirm);
  };

  return (
    <div
      data-overlay-item={`ai-analysis-${job.kind}`}
      role="status"
      aria-live="polite"
      className="pointer-events-auto w-96 max-w-full rounded-xl border border-default bg-floating p-3.5 shadow-elev-2"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Sparkles className="size-4 shrink-0 text-accent-solid" aria-hidden="true" />
          <h3 className="truncate text-label font-semibold text-foreground">
            {title}
          </h3>
        </div>
        <span className="shrink-0 font-mono text-label-sm text-tertiary tabular-nums">
          {job.progress.total > 0 ? `${job.progress.current} / ${job.progress.total}` : '…'}
        </span>
      </div>

      <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-fill-hover">
        <div
          className="h-full w-full origin-left rounded-full bg-accent-solid transition-transform duration-base ease-out-snappy"
          style={{ transform: `scaleX(${percent / 100})` }}
        />
      </div>

      <p className="mt-2 truncate text-label-sm text-secondary">
        {statusText}
      </p>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-subtle pt-2.5">
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={handleTogglePause}
            className="inline-flex items-center gap-1 rounded-md border border-default bg-raised px-2 py-1 text-label-sm font-medium text-foreground transition-colors duration-micro hover:bg-fill-hover"
          >
            {job.isPaused ? (
              <>
                <Play className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{t('aiAnalysisOverlay.resume')}</span>
              </>
            ) : (
              <>
                <Pause className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{t('aiAnalysisOverlay.pause')}</span>
              </>
            )}
          </button>
          <button
            type="button"
            onClick={handleStop}
            className="inline-flex items-center gap-1 rounded-md border border-default bg-raised px-2 py-1 text-label-sm font-medium text-secondary transition-colors duration-micro hover:border-destructive/40 hover:bg-destructive-tint hover:text-destructive"
          >
            <Square className="size-3 shrink-0" aria-hidden="true" />
            <span>{t('aiAnalysisOverlay.stop')}</span>
          </button>
        </div>

        {showReturn && (
          <button
            type="button"
            onClick={onReturn}
            title={returnLabel}
            className="min-w-0 max-w-full truncate text-label-sm font-medium text-accent-text hover:underline"
          >
            {returnLabel}
          </button>
        )}
      </div>
    </div>
  );
};

/**
 * Persistent background AI analysis status indicator rendered inside
 * FloatingOverlayDock when a repository or discovery AI job continues running
 * while the user navigates to another top-level view. A paused discovery job
 * stays visible on its origin view too because DiscoveryView exposes no resume
 * control of its own.
 */
export const BackgroundAIAnalysisIndicator: React.FC = () => {
  const { currentView, setCurrentView } = useAppStore(useShallow((state) => ({
    currentView: state.currentView,
    setCurrentView: state.setCurrentView,
  })));
  const jobs = useAIAnalysisJobs();

  const backgroundJobs = [jobs.repositories, jobs.discovery].filter(
    (job) => job.isRunning
      && (currentView !== job.originView || (job.kind === 'discovery' && job.isPaused)),
  );

  if (backgroundJobs.length === 0) return null;

  return (
    <>
      {backgroundJobs.map((job) => (
        <BackgroundAIAnalysisCard
          key={job.kind}
          job={job}
          onReturn={() => setCurrentView(job.originView)}
          showReturn={currentView !== job.originView}
        />
      ))}
    </>
  );
};

export default BackgroundAIAnalysisIndicator;

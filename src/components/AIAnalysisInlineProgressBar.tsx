import React from 'react';
import { Pause, Play } from 'lucide-react';
import { useT } from '../i18n/useT';
import { Button } from './ui/button';

export interface AIAnalysisInlineProgressBarProps {
  current: number;
  total: number;
  isPaused: boolean;
  onTogglePause: () => void;
  onStop: () => void;
  ariaLabel?: string;
  showKeepTabOpenHint?: boolean;
}

export const AIAnalysisInlineProgressBar: React.FC<AIAnalysisInlineProgressBarProps> = ({
  current,
  total,
  isPaused,
  onTogglePause,
  onStop,
  ariaLabel,
  showKeepTabOpenHint = true,
}) => {
  const t = useT('repositories');

  if (total <= 0) return null;

  const percent = Math.min(100, Math.round((current / total) * 100));
  const pauseResumeLabel = isPaused ? t('repositoryList.resume') : t('repositoryList.pause');

  return (
    <div
      className="flex flex-wrap items-center gap-2 rounded-md border border-subtle bg-sunken px-2.5 py-1"
      data-testid="ai-analysis-inline-progress"
    >
      <div
        role="progressbar"
        aria-label={ariaLabel ?? `${current}/${total}`}
        aria-valuenow={current}
        aria-valuemin={0}
        aria-valuemax={total}
        className="h-1.5 w-20 overflow-hidden rounded-full bg-fill-hover sm:w-28"
      >
        <div
          className="h-full rounded-full bg-accent-solid transition-[width] duration-300"
          style={{ width: `${percent}%` }}
        />
      </div>
      <span className="text-label-sm text-secondary tabular-nums">
        {current}/{total} · {percent}%
      </span>
      <Button
        type="button"
        variant="outline"
        size="icon-sm"
        onClick={onTogglePause}
        className="size-control-sm rounded-sm text-secondary hover:text-foreground"
        aria-label={pauseResumeLabel}
        title={pauseResumeLabel}
      >
        {isPaused ? (
          <Play className="size-3.5" aria-hidden="true" />
        ) : (
          <Pause className="size-3.5" aria-hidden="true" />
        )}
      </Button>
      <Button
        type="button"
        variant="danger"
        size="sm"
        onClick={onStop}
        className="h-control-sm rounded-sm px-2 text-label-sm"
      >
        {t('repositoryList.stop')}
      </Button>
      {showKeepTabOpenHint && (
        <span className="text-label-sm text-tertiary">
          {t('repositoryList.foreground-keep-tab-open-hint')}
        </span>
      )}
    </div>
  );
};

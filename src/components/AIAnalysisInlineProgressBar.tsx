import React from 'react';
import { Bot, Pause, Play } from 'lucide-react';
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
  variant?: 'compact' | 'card';
  currentItemLabel?: string | null;
}

export const AIAnalysisInlineProgressBar: React.FC<AIAnalysisInlineProgressBarProps> = ({
  current,
  total,
  isPaused,
  onTogglePause,
  onStop,
  ariaLabel,
  showKeepTabOpenHint = true,
  variant = 'compact',
  currentItemLabel,
}) => {
  const t = useT('repositories');

  if (total <= 0) return null;

  const percent = Math.min(100, Math.round((current / total) * 100));
  const pausedStatusText = currentItemLabel
    ? t('repositoryList.paused-at-item', { item: currentItemLabel })
    : t('repositoryList.analysis-paused');
  const hintText = isPaused
    ? t('repositoryList.paused-progress-preserved-hint')
    : t('repositoryList.foreground-keep-tab-open-hint');
  const fillClassName = isPaused
    ? 'h-full rounded-full bg-border-strong transition-[width] duration-300'
    : 'h-full rounded-full bg-accent-solid transition-[width] duration-300';

  const pauseResumeButton = isPaused ? (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={onTogglePause}
      className="h-control-sm gap-1 rounded-sm px-2 text-label-sm font-medium text-foreground"
    >
      <Play className="size-3.5 shrink-0" aria-hidden="true" />
      <span>{t('repositoryList.resume')}</span>
    </Button>
  ) : (
    <Button
      type="button"
      variant="outline"
      size="icon-sm"
      onClick={onTogglePause}
      className="size-control-sm rounded-sm text-secondary hover:text-foreground"
      aria-label={t('repositoryList.pause')}
      title={t('repositoryList.pause')}
    >
      <Pause className="size-3.5" aria-hidden="true" />
    </Button>
  );

  const stopButton = (
    <Button
      type="button"
      variant="danger"
      size="sm"
      onClick={onStop}
      className="h-control-sm rounded-sm px-2 text-label-sm"
    >
      {t('repositoryList.stop')}
    </Button>
  );

  if (variant === 'card') {
    return (
      <div
        className="flex flex-col gap-1.5 rounded-md border border-subtle bg-paper px-3 py-2"
        data-testid="ai-analysis-inline-progress"
        data-paused={isPaused ? 'true' : 'false'}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {isPaused ? (
              <Pause className="size-3.5 shrink-0 text-tertiary" aria-hidden="true" />
            ) : (
              <Bot className="size-3.5 shrink-0 text-accent-text" aria-hidden="true" />
            )}
            <div
              role="progressbar"
              aria-label={ariaLabel ?? `${current}/${total}`}
              aria-valuenow={current}
              aria-valuemin={0}
              aria-valuemax={total}
              className="h-1.5 flex-1 overflow-hidden rounded-full bg-fill-hover"
            >
              <div className={fillClassName} style={{ width: `${percent}%` }} />
            </div>
            <span className="shrink-0 text-label-sm text-secondary tabular-nums">
              {current}/{total} · {percent}%
            </span>
            {isPaused && (
              <span className="shrink-0 rounded-sm bg-sunken px-1.5 py-0.5 text-caption font-medium text-secondary">
                {t('repositoryList.analysis-paused')}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {pauseResumeButton}
            {stopButton}
          </div>
        </div>
        {(isPaused || showKeepTabOpenHint) && (
          <span className="truncate text-label-sm text-tertiary">
            {isPaused
              ? showKeepTabOpenHint
                ? `${pausedStatusText} · ${hintText}`
                : pausedStatusText
              : hintText}
          </span>
        )}
      </div>
    );
  }

  return (
    <div
      className="flex flex-wrap items-center gap-2 rounded-md border border-subtle bg-sunken px-2.5 py-1"
      data-testid="ai-analysis-inline-progress"
      data-paused={isPaused ? 'true' : 'false'}
    >
      <div
        role="progressbar"
        aria-label={ariaLabel ?? `${current}/${total}`}
        aria-valuenow={current}
        aria-valuemin={0}
        aria-valuemax={total}
        className="h-1.5 w-20 overflow-hidden rounded-full bg-fill-hover sm:w-28"
      >
        <div className={fillClassName} style={{ width: `${percent}%` }} />
      </div>
      <span className="text-label-sm text-secondary tabular-nums">
        {current}/{total} · {percent}%
      </span>
      {isPaused && (
        <span className="text-label-sm font-medium text-secondary">{pausedStatusText}</span>
      )}
      {pauseResumeButton}
      {stopButton}
      {showKeepTabOpenHint && <span className="text-label-sm text-tertiary">{hintText}</span>}
    </div>
  );
};

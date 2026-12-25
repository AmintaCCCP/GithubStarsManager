import React from 'react';
import { cn } from '../../lib/utils';

export interface ProgressBarProps {
  value: number;
  max: number;
  ariaLabel: string;
  ariaValueText?: string;
  /**
   * Visual fill rendering strategy:
   * - `'scale'` uses GPU-composited `transform: scaleX(...)`
   * - `'width'` uses percentage `width: ...%`
   */
  mode?: 'scale' | 'width';
  className?: string;
  trackClassName?: string;
  fillClassName?: string;
}

/**
 * Shared accessible progress bar primitive implementing WCAG 2.2 SC 4.1.2 / 4.1.3
 * `role="progressbar"` semantics with clamped numeric bounds.
 */
export const ProgressBar: React.FC<ProgressBarProps> = ({
  value,
  max,
  ariaLabel,
  ariaValueText,
  mode = 'scale',
  className,
  trackClassName,
  fillClassName,
}) => {
  const safeMax = Number.isFinite(max) && max > 0 ? max : 0;
  const safeValue =
    safeMax > 0 && Number.isFinite(value) ? Math.min(safeMax, Math.max(0, value)) : 0;
  const ratio = safeMax > 0 ? safeValue / safeMax : 0;
  const percent = Math.round(ratio * 100);

  return (
    <div
      role="progressbar"
      aria-label={ariaLabel}
      aria-valuemin={0}
      aria-valuemax={safeMax}
      aria-valuenow={safeValue}
      aria-valuetext={ariaValueText}
      className={cn(
        'h-1.5 w-full overflow-hidden rounded-full bg-fill-hover',
        trackClassName,
        className,
      )}
    >
      {mode === 'width' ? (
        <div
          className={cn(
            'h-full rounded-full bg-accent-solid transition-[width] duration-300',
            fillClassName,
          )}
          style={{ width: `${percent}%` }}
        />
      ) : (
        <div
          className={cn(
            'h-full w-full origin-left bg-accent-solid transition-transform duration-200',
            fillClassName,
          )}
          style={{ transform: `scaleX(${ratio})` }}
        />
      )}
    </div>
  );
};

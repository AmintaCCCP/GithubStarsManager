import React, { useEffect, useRef, useState } from 'react';
import { cn } from '../../lib/utils';

export interface LiveStatusRegionProps {
  /** Message to announce. Empty/nullish clears the live region while keeping it mounted. */
  message?: string | null;
  /** Optional debounce window in milliseconds for high-frequency updates (e.g. filter counts). */
  debounceMs?: number;
  /** ARIA live politeness level (defaults to `'polite'`). */
  politeness?: 'polite' | 'assertive';
  /**
   * When true, suppresses announcing the initial `message` value present at mount
   * so static initial counts/status labels are not spoken until they actually change.
   */
  silentOnMount?: boolean;
  /**
   * Optional explicit ARIA role. Leave unset for persistent sr-only live
   * regions inside `main.app-main`: `scripts/ui-preview/shoot.mjs` treats any
   * `[role="status"]` there as an unfinished Suspense Loading frame and fails
   * the screenshot. Bare `aria-live="polite"` announces identically.
   */
  role?: 'status' | 'alert';
  className?: string;
}

/**
 * Persistent visually-hidden live region (`sr-only`) implementing WCAG 2.2 SC 4.1.3.
 *
 * Always remains mounted in the DOM before text updates arrive so NVDA, JAWS,
 * and VoiceOver reliably announce subsequent status changes.
 */
export const LiveStatusRegion: React.FC<LiveStatusRegionProps> = ({
  message,
  debounceMs = 0,
  politeness = 'polite',
  silentOnMount = false,
  role,
  className,
}) => {
  const normalized = (message ?? '').trim();
  const initialNormalizedRef = useRef(normalized);
  const hasChangedRef = useRef(!silentOnMount);
  const [announced, setAnnounced] = useState<string>(
    silentOnMount || debounceMs > 0 ? '' : normalized,
  );

  useEffect(() => {
    if (!hasChangedRef.current) {
      if (normalized === initialNormalizedRef.current) {
        return;
      }
      hasChangedRef.current = true;
    }

    if (debounceMs <= 0) {
      setAnnounced(normalized);
      return;
    }

    if (!normalized) {
      setAnnounced('');
      return;
    }

    const timer = setTimeout(() => {
      setAnnounced(normalized);
    }, debounceMs);

    return () => {
      clearTimeout(timer);
    };
  }, [normalized, debounceMs]);

  return (
    <div role={role} aria-live={politeness} aria-atomic="true" className={cn('sr-only', className)}>
      {announced}
    </div>
  );
};

export interface ProgressMilestoneOptions {
  active: boolean;
  current: number;
  total: number;
  phase?: string | null;
  /** Percentage step for milestone announcements (defaults to 25: 25%, 50%, 75%, 100%). */
  milestoneStep?: number;
  formatMessage: (params: {
    current: number;
    total: number;
    percent: number;
    phase?: string | null;
  }) => string;
}

/**
 * Computes a throttled live announcement string for progress updates:
 * announces on phase transition, every `milestoneStep`% (default 25%), and on completion (100%).
 */
// eslint-disable-next-line react-refresh/only-export-components
export function useProgressMilestoneAnnouncement({
  active,
  current,
  total,
  phase,
  milestoneStep = 25,
  formatMessage,
}: ProgressMilestoneOptions): string {
  const [announcement, setAnnouncement] = useState('');
  const lastPhaseRef = useRef<string | null | undefined>(undefined);
  const lastBucketRef = useRef<number>(-1);
  const wasActiveRef = useRef(false);
  const formatMessageRef = useRef(formatMessage);
  formatMessageRef.current = formatMessage;

  useEffect(() => {
    if (!active || total <= 0) {
      if (wasActiveRef.current) {
        wasActiveRef.current = false;
        lastPhaseRef.current = undefined;
        lastBucketRef.current = -1;
        setAnnouncement('');
      }
      return;
    }

    const safeCurrent = Math.min(total, Math.max(0, current));
    const exactPercent = Math.min(100, Math.max(0, (safeCurrent / total) * 100));
    const percent = Math.round(exactPercent);
    const step = milestoneStep > 0 ? milestoneStep : 25;
    // Bucket by exact progress so rounding 199/200 (99.5%) up to 100% does not
    // announce completion early or suppress the real 200/200 announcement.
    const bucket = exactPercent >= 100 ? 100 : Math.floor(exactPercent / step) * step;

    const phaseChanged = !wasActiveRef.current || lastPhaseRef.current !== phase;
    const reachedMilestone =
      (bucket >= step && bucket > lastBucketRef.current) ||
      (exactPercent >= 100 && lastBucketRef.current < 100);

    if (phaseChanged || reachedMilestone) {
      wasActiveRef.current = true;
      lastPhaseRef.current = phase;
      lastBucketRef.current = phaseChanged ? bucket : Math.max(lastBucketRef.current, bucket);
      setAnnouncement(
        formatMessageRef.current({
          current: safeCurrent,
          total,
          percent,
          phase,
        }),
      );
    }
  }, [active, current, total, phase, milestoneStep]);

  return announcement;
}

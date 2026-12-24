import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useForegroundTaskGuard } from './useForegroundTaskGuard';

export interface BatchJobProgress {
  current: number;
  total: number;
}

export interface BatchJobContext {
  signal: AbortSignal;
  isStopRequested: () => boolean;
  setProgress: (current: number, total?: number) => void;
  incrementProgress: (delta?: number) => void;
}

export interface BatchJobRunResult<T> {
  completed: boolean;
  stopped: boolean;
  value?: T;
}

export interface BatchJobController {
  isRunning: boolean;
  progress: BatchJobProgress;
  requestStop: () => void;
  run: <T>(
    total: number,
    executor: (context: BatchJobContext) => Promise<T>,
  ) => Promise<BatchJobRunResult<T>>;
}

const EMPTY_PROGRESS: BatchJobProgress = { current: 0, total: 0 };

/**
 * Shared lifecycle hook for foreground multi-request batch jobs.
 * Keeps transient abort/running refs local to the hook instance (no global
 * Zustand store state) and coordinates `useForegroundTaskGuard` while active.
 */
export const useBatchJob = (): BatchJobController => {
  const [isRunning, setIsRunning] = useState(false);
  const [progress, setProgressState] = useState<BatchJobProgress>(EMPTY_PROGRESS);

  const isRunningRef = useRef(false);
  const stopRequestedRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const progressRef = useRef<BatchJobProgress>(EMPTY_PROGRESS);
  const mountedRef = useRef(true);

  useForegroundTaskGuard(isRunning);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopRequestedRef.current = true;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      isRunningRef.current = false;
      progressRef.current = EMPTY_PROGRESS;
    };
  }, []);

  const requestStop = useCallback(() => {
    if (!isRunningRef.current) return;
    stopRequestedRef.current = true;
    abortControllerRef.current?.abort();
  }, []);

  const run = useCallback(
    async <T>(
      total: number,
      executor: (context: BatchJobContext) => Promise<T>,
    ): Promise<BatchJobRunResult<T>> => {
      if (isRunningRef.current) {
        return { completed: false, stopped: false };
      }

      const controller = new AbortController();
      abortControllerRef.current = controller;
      isRunningRef.current = true;
      stopRequestedRef.current = false;

      const normalizedTotal = Math.max(0, total);
      progressRef.current = { current: 0, total: normalizedTotal };
      if (mountedRef.current) {
        setIsRunning(true);
        setProgressState({ current: 0, total: normalizedTotal });
      }

      const updateProgress = (current: number, nextTotal?: number) => {
        if (abortControllerRef.current !== controller) return;
        const resolvedTotal = Math.max(0, nextTotal ?? progressRef.current.total);
        const clampedCurrent = Math.max(0, Math.min(current, resolvedTotal));
        progressRef.current = { current: clampedCurrent, total: resolvedTotal };
        if (mountedRef.current) {
          setProgressState(progressRef.current);
        }
      };

      const context: BatchJobContext = {
        signal: controller.signal,
        isStopRequested: () => stopRequestedRef.current || controller.signal.aborted,
        setProgress: updateProgress,
        incrementProgress: (delta = 1) => {
          updateProgress(progressRef.current.current + delta);
        },
      };

      try {
        const value = await executor(context);
        return {
          completed: true,
          stopped: stopRequestedRef.current || controller.signal.aborted,
          value,
        };
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
          isRunningRef.current = false;
          stopRequestedRef.current = false;
          progressRef.current = EMPTY_PROGRESS;
          if (mountedRef.current) {
            setIsRunning(false);
            setProgressState(EMPTY_PROGRESS);
          }
        }
      }
    },
    [],
  );

  return useMemo(
    () => ({
      isRunning,
      progress,
      requestStop,
      run,
    }),
    [isRunning, progress, requestStop, run],
  );
};

import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useBatchJob } from './useBatchJob';

const mocks = vi.hoisted(() => ({
  useForegroundTaskGuard: vi.fn(),
}));

vi.mock('./useForegroundTaskGuard', () => ({
  useForegroundTaskGuard: mocks.useForegroundTaskGuard,
}));

describe('useBatchJob', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('tracks progress, activates useForegroundTaskGuard while running, and resets on completion', async () => {
    const { result } = renderHook(() => useBatchJob());

    expect(result.current.isRunning).toBe(false);
    expect(result.current.progress).toEqual({ current: 0, total: 0 });
    expect(mocks.useForegroundTaskGuard).toHaveBeenLastCalledWith(false);

    let stepOne!: () => void;
    let stepTwo!: () => void;
    let runPromise!: Promise<{ completed: boolean; stopped: boolean; value?: string }>;

    await act(async () => {
      runPromise = result.current.run(2, async (ctx) => {
        await new Promise<void>((resolve) => {
          stepOne = resolve;
        });
        ctx.setProgress(1, 2);
        await new Promise<void>((resolve) => {
          stepTwo = resolve;
        });
        ctx.incrementProgress();
        return 'done';
      });
      await Promise.resolve();
    });

    expect(result.current.isRunning).toBe(true);
    expect(result.current.progress).toEqual({ current: 0, total: 2 });
    expect(mocks.useForegroundTaskGuard).toHaveBeenLastCalledWith(true);

    // Concurrent calls while running are ignored
    let duplicateResult!: { completed: boolean; stopped: boolean };
    await act(async () => {
      duplicateResult = await result.current.run(5, async () => undefined);
    });
    expect(duplicateResult).toEqual({ completed: false, stopped: false });

    await act(async () => {
      stepOne();
      await Promise.resolve();
    });
    expect(result.current.progress).toEqual({ current: 1, total: 2 });

    let finalResult!: { completed: boolean; stopped: boolean; value?: string };
    await act(async () => {
      stepTwo();
      finalResult = await runPromise;
    });

    expect(finalResult).toEqual({ completed: true, stopped: false, value: 'done' });
    expect(result.current.isRunning).toBe(false);
    expect(result.current.progress).toEqual({ current: 0, total: 0 });
    expect(mocks.useForegroundTaskGuard).toHaveBeenLastCalledWith(false);
  });

  it('aborts signal, flags stopRequested, and releases foreground guard when requestStop is called', async () => {
    const { result } = renderHook(() => useBatchJob());

    let capturedSignal: AbortSignal | undefined;
    let capturedIsStopRequested: (() => boolean) | undefined;
    let releaseWork!: () => void;
    let runPromise!: Promise<{ completed: boolean; stopped: boolean }>;

    await act(async () => {
      runPromise = result.current.run(3, async (ctx) => {
        capturedSignal = ctx.signal;
        capturedIsStopRequested = ctx.isStopRequested;
        await new Promise<void>((resolve) => {
          releaseWork = resolve;
        });
      });
      await Promise.resolve();
    });

    expect(capturedSignal?.aborted).toBe(false);
    expect(capturedIsStopRequested?.()).toBe(false);

    act(() => {
      result.current.requestStop();
    });

    expect(capturedSignal?.aborted).toBe(true);
    expect(capturedIsStopRequested?.()).toBe(true);

    let runResult!: { completed: boolean; stopped: boolean };
    await act(async () => {
      releaseWork();
      runResult = await runPromise;
    });

    expect(runResult).toEqual({ completed: true, stopped: true, value: undefined });
    expect(result.current.isRunning).toBe(false);
    expect(mocks.useForegroundTaskGuard).toHaveBeenLastCalledWith(false);
  });

  it('aborts active signal cleanly when unmounted mid-job', async () => {
    const { result, unmount } = renderHook(() => useBatchJob());

    let capturedSignal: AbortSignal | undefined;
    let releaseWork!: () => void;

    await act(async () => {
      void result.current.run(2, async (ctx) => {
        capturedSignal = ctx.signal;
        await new Promise<void>((resolve) => {
          releaseWork = resolve;
        });
      });
      await Promise.resolve();
    });

    expect(capturedSignal?.aborted).toBe(false);
    unmount();
    expect(capturedSignal?.aborted).toBe(true);
    releaseWork();
  });
});

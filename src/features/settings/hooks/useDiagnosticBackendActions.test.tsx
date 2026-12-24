import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LogEntry } from '../../../services/logger';
import { useDiagnosticBackendActions } from './useDiagnosticBackendActions';

vi.mock('../../../services/backendAdapter', () => ({
  backend: { isAvailable: true, backendUrl: 'http://backend.test' },
}));

const entry = {
  timestamp: '2026-08-25T00:00:00.000Z',
  level: 'info',
  message: 'Backend is healthy',
} as LogEntry;

describe('useDiagnosticBackendActions', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('backend unavailable')));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('preserves displayed backend logs when a later refresh fails', async () => {
    const { result } = renderHook(() => useDiagnosticBackendActions({ selectedScope: 'frontend' }));
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => [entry],
      headers: { get: (name: string) => (name === 'X-Log-Count' ? '1' : null) },
    } as unknown as Response);

    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.backendEntries).toEqual([entry]);
    expect(result.current.backendLogCount).toBe(1);

    fetchMock.mockResolvedValueOnce({ ok: false } as Response);
    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.backendEntries).toEqual([entry]);
    expect(result.current.backendLogCount).toBe(1);
  });

  it('pauses 10s polling when enabled is false while preserving entries, and catches up on resume', async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi.mocked(fetch);
      const entry2 = {
        timestamp: '2026-08-25T00:01:00.000Z',
        level: 'warn',
        message: 'Backend resumed',
      } as LogEntry;

      fetchMock.mockImplementation(async (input) => {
        const url = String(input);
        if (url === '/api/logs/debug') {
          return { ok: true, json: async () => ({ debugMode: false }) } as Response;
        }
        if (url.startsWith('/api/logs')) {
          return {
            ok: true,
            json: async () => [entry],
            headers: { get: (name: string) => (name === 'X-Log-Count' ? '1' : null) },
          } as unknown as Response;
        }
        return { ok: false } as Response;
      });

      const countLogPolls = () =>
        fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/logs?')).length;

      const { result, rerender } = renderHook(
        ({ enabled }: { enabled: boolean }) =>
          useDiagnosticBackendActions({ selectedScope: 'all', enabled }),
        { initialProps: { enabled: true } },
      );

      await act(async () => {
        await Promise.resolve();
      });
      expect(countLogPolls()).toBe(1);
      expect(result.current.backendEntries).toEqual([entry]);
      expect(result.current.backendLogCount).toBe(1);

      // Pause polling: existing entries must be preserved and 0 polls should fire over 60s
      rerender({ enabled: false });
      const pollsBeforePause = countLogPolls();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(countLogPolls()).toBe(pollsBeforePause);
      expect(result.current.backendEntries).toEqual([entry]);
      expect(result.current.backendLogCount).toBe(1);

      // Resume polling: immediate catch-up refresh + 10s interval resumes
      fetchMock.mockImplementation(async (input) => {
        const url = String(input);
        if (url.startsWith('/api/logs?')) {
          return {
            ok: true,
            json: async () => [entry2],
            headers: { get: (name: string) => (name === 'X-Log-Count' ? '2' : null) },
          } as unknown as Response;
        }
        return { ok: true, json: async () => ({ debugMode: false }) } as Response;
      });

      rerender({ enabled: true });
      await act(async () => {
        await Promise.resolve();
      });
      expect(countLogPolls()).toBe(pollsBeforePause + 1);
      expect(result.current.backendEntries).toEqual([entry2]);
      expect(result.current.backendLogCount).toBe(2);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(countLogPolls()).toBe(pollsBeforePause + 2);
    } finally {
      vi.useRealTimers();
    }
  });
});

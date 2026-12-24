import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeepAliveViewActiveContext } from '../../hooks/useKeepAliveViewActive';
import { logger, type LogEntry } from '../../services/logger';
import { getNetworkEntries } from '../../services/fetchCapture';
import { DiagnosticLogsPanel } from './DiagnosticLogsPanel';

vi.mock('../../services/backendAdapter', () => ({
  backend: { isAvailable: true, backendUrl: 'http://backend.test' },
}));

vi.mock('../../services/fetchCapture', () => ({
  getNetworkEntries: vi.fn(() => []),
}));

vi.mock('../../hooks/useDialog', () => ({
  useDialog: () => ({ confirm: vi.fn().mockResolvedValue(true) }),
}));

const mockT = ((key: string) => key) as unknown as React.ComponentProps<
  typeof DiagnosticLogsPanel
>['t'];

function setDocumentVisibilityState(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state,
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('DiagnosticLogsPanel visibility gating', () => {
  let diagnosticsReadMock: ReturnType<typeof vi.fn>;
  let fetchMock: ReturnType<typeof vi.fn>;
  const getNetworkEntriesMock = vi.mocked(getNetworkEntries);

  beforeEach(() => {
    vi.useFakeTimers();
    logger.clear();
    sessionStorage.clear();
    setDocumentVisibilityState('visible');

    diagnosticsReadMock = vi.fn().mockResolvedValue({
      success: true,
      main: [
        {
          id: 'main-1',
          timestamp: '2026-08-25T00:00:01.000Z',
          level: 'info',
          module: 'electron',
          message: 'Main journal ready',
          source: 'main',
        } as unknown as LogEntry,
      ],
      plugins: [],
    });

    window.electronAPI = {
      diagnostics: {
        read: diagnosticsReadMock,
      },
    } as unknown as Window['electronAPI'];

    fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/logs/debug') {
        return { ok: true, json: async () => ({ debugMode: false }) } as Response;
      }
      if (url.startsWith('/api/logs?')) {
        return {
          ok: true,
          json: async () => [
            {
              id: 'be-1',
              timestamp: '2026-08-25T00:00:02.000Z',
              level: 'info',
              module: 'server',
              message: 'Backend log entry',
              source: 'backend',
            } as unknown as LogEntry,
          ],
          headers: { get: (name: string) => (name === 'X-Log-Count' ? '1' : null) },
        } as unknown as Response;
      }
      return { ok: false } as Response;
    });
    vi.stubGlobal('fetch', fetchMock);
    getNetworkEntriesMock.mockReset();
    getNetworkEntriesMock.mockReturnValue([]);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    delete window.electronAPI;
    setDocumentVisibilityState('visible');
    logger.clear();
    sessionStorage.clear();
  });

  const countBackendLogPolls = () =>
    fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/logs?')).length;

  it('performs zero polls and ignores log events when KeepAliveViewActiveContext is false', async () => {
    render(
      <KeepAliveViewActiveContext.Provider value={false}>
        <DiagnosticLogsPanel t={mockT} />
      </KeepAliveViewActiveContext.Provider>,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(countBackendLogPolls()).toBe(0);
    expect(diagnosticsReadMock).not.toHaveBeenCalled();
    expect(getNetworkEntriesMock).not.toHaveBeenCalled();

    // Emit frontend log while hidden: panel must not subscribe or display it while inactive
    act(() => {
      logger.info('sync', 'Hidden-view log event');
    });
    expect(screen.queryByText('Hidden-view log event')).not.toBeInTheDocument();
  });

  it('stops all timers and listeners when document.visibilityState becomes hidden, and catches up on resume while preserving filters', async () => {
    const { rerender } = render(
      <KeepAliveViewActiveContext.Provider value={true}>
        <DiagnosticLogsPanel t={mockT} />
      </KeepAliveViewActiveContext.Provider>,
    );

    await act(async () => {
      await Promise.resolve();
    });

    // Enable frontend debug + open network ledger so the 2s network timer is active
    fireEvent.click(
      screen.getByRole('switch', { name: 'diagnosticLogsPanel.toggle-frontend-debug' }),
    );
    fireEvent.click(screen.getByRole('button', { name: /diagnosticLogsPanel\.network-ledger/ }));

    // Set user filter state (search query + toggle warn level off)
    const searchInput = screen.getByLabelText('diagnosticLogsPanel.search-log-modules-or-messages');
    fireEvent.change(searchInput, { target: { value: 'catchup' } });
    fireEvent.click(screen.getByRole('button', { name: 'warn' }));

    const backendPollsBeforeHide = countBackendLogPolls();
    const ipcReadsBeforeHide = diagnosticsReadMock.mock.calls.length;
    const networkPollsBeforeHide = getNetworkEntriesMock.mock.calls.length;

    expect(backendPollsBeforeHide).toBeGreaterThanOrEqual(1);
    expect(ipcReadsBeforeHide).toBeGreaterThanOrEqual(1);
    expect(networkPollsBeforeHide).toBeGreaterThanOrEqual(1);

    // Hide browser tab / minimize Electron window
    act(() => {
      setDocumentVisibilityState('hidden');
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(countBackendLogPolls()).toBe(backendPollsBeforeHide);
    expect(diagnosticsReadMock).toHaveBeenCalledTimes(ipcReadsBeforeHide);
    expect(getNetworkEntriesMock).toHaveBeenCalledTimes(networkPollsBeforeHide);

    // Log emitted while hidden should not appear until resumed
    act(() => {
      logger.info('sync', 'catchup log emitted while hidden');
    });
    expect(screen.queryByText('catchup log emitted while hidden')).not.toBeInTheDocument();

    // Also verify keep-alive view inactive keeps polling paused even if document becomes visible
    rerender(
      <KeepAliveViewActiveContext.Provider value={false}>
        <DiagnosticLogsPanel t={mockT} />
      </KeepAliveViewActiveContext.Provider>,
    );
    act(() => {
      setDocumentVisibilityState('visible');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(countBackendLogPolls()).toBe(backendPollsBeforeHide);
    expect(diagnosticsReadMock).toHaveBeenCalledTimes(ipcReadsBeforeHide);
    expect(getNetworkEntriesMock).toHaveBeenCalledTimes(networkPollsBeforeHide);

    // Resume keep-alive view -> immediate catch-up across all sources + filters preserved
    await act(async () => {
      rerender(
        <KeepAliveViewActiveContext.Provider value={true}>
          <DiagnosticLogsPanel t={mockT} />
        </KeepAliveViewActiveContext.Provider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(countBackendLogPolls()).toBe(backendPollsBeforeHide + 1);
    expect(diagnosticsReadMock).toHaveBeenCalledTimes(ipcReadsBeforeHide + 1);
    expect(getNetworkEntriesMock).toHaveBeenCalledTimes(networkPollsBeforeHide + 1);
    expect(screen.getByText('catchup log emitted while hidden')).toBeInTheDocument();

    // User filters preserved across hide/show
    expect(screen.getByLabelText('diagnosticLogsPanel.search-log-modules-or-messages')).toHaveValue(
      'catchup',
    );
    expect(screen.getByRole('button', { name: 'warn' })).toHaveAttribute('aria-pressed', 'false');
  });
});

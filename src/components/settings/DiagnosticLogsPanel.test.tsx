import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

const dialogMocks = vi.hoisted(() => ({
  confirm: vi.fn().mockResolvedValue(true),
  toast: vi.fn(),
}));

vi.mock('../../hooks/useDialog', () => ({
  useDialog: () => dialogMocks,
}));

vi.mock('../../store/useAppStore', () => {
  const state = { language: 'zh', repositories: [] };
  const useAppStore = (selector?: (s: typeof state) => unknown) =>
    selector ? selector(state) : state;
  useAppStore.getState = () => state;
  return { useAppStore };
});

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
      <KeepAliveViewActiveContext value={false}>
        <DiagnosticLogsPanel t={mockT} />
      </KeepAliveViewActiveContext>,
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
      <KeepAliveViewActiveContext value={true}>
        <DiagnosticLogsPanel t={mockT} />
      </KeepAliveViewActiveContext>,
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
      <KeepAliveViewActiveContext value={false}>
        <DiagnosticLogsPanel t={mockT} />
      </KeepAliveViewActiveContext>,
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
        <KeepAliveViewActiveContext value={true}>
          <DiagnosticLogsPanel t={mockT} />
        </KeepAliveViewActiveContext>,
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

describe('DiagnosticLogsPanel interactions and desktop diagnostics', () => {
  let diagnosticsReadMock: ReturnType<typeof vi.fn>;
  let diagnosticsClearMock: ReturnType<typeof vi.fn>;
  let diagnosticsExportBundleMock: ReturnType<typeof vi.fn>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    logger.clear();
    sessionStorage.clear();
    dialogMocks.confirm.mockReset().mockResolvedValue(true);
    dialogMocks.toast.mockReset();

    diagnosticsReadMock = vi.fn().mockResolvedValue({
      success: true,
      main: [
        {
          id: 'main-1',
          timestamp: '2026-08-25T00:00:01.000Z',
          level: 'warn',
          module: 'electron',
          message: 'Main journal warning',
          source: 'main',
          data: { code: 'E_TEST', retries: 2 },
        } as unknown as LogEntry,
      ],
      plugins: [
        {
          id: 'plugin-1',
          timestamp: '2026-08-25T00:00:02.000Z',
          level: 'info',
          module: 'plugin:demo',
          message: 'Plugin log entry',
          source: 'plugin',
          data: { pluginId: 'demo' },
        } as unknown as LogEntry,
      ],
    });
    diagnosticsClearMock = vi.fn().mockResolvedValue({ success: true });
    diagnosticsExportBundleMock = vi.fn().mockResolvedValue({
      success: true,
      filePath: '/tmp/diagnostics-bundle.json',
    });

    window.electronAPI = {
      diagnostics: {
        read: diagnosticsReadMock,
        clear: diagnosticsClearMock,
        exportBundle: diagnosticsExportBundleMock,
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
          json: async () => [],
          headers: { get: () => '0' },
        } as unknown as Response;
      }
      return { ok: true, json: async () => ({}) } as Response;
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete window.electronAPI;
    logger.clear();
    sessionStorage.clear();
  });

  it('calls diagnostics.clear for desktop main scope and refreshes desktop logs', async () => {
    render(
      <KeepAliveViewActiveContext value={true}>
        <DiagnosticLogsPanel t={mockT} />
      </KeepAliveViewActiveContext>,
    );

    // Wait for initial desktop read
    expect(await screen.findByText('Main journal warning')).toBeInTheDocument();

    // Switch to Main Process tab
    fireEvent.click(screen.getByRole('button', { name: 'diagnosticLogsPanel.source-main' }));

    // Clear logs -> should call window.electronAPI.diagnostics.clear({ scope: 'main' })
    const clearBtn = screen.getByRole('button', { name: /diagnosticLogsPanel\.clear/ });
    await act(async () => {
      fireEvent.click(clearBtn);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(diagnosticsClearMock).toHaveBeenCalledWith({ scopes: ['main'] });
    expect(dialogMocks.toast).toHaveBeenCalledWith(expect.any(String), 'success');
  });

  it('opens structured data modal for non-HTTP logs with data and supports search clear & empty-state filter reset', async () => {
    render(
      <KeepAliveViewActiveContext value={true}>
        <DiagnosticLogsPanel t={mockT} />
      </KeepAliveViewActiveContext>,
    );

    const rowMessage = await screen.findByText('Main journal warning');

    // Clicking a non-HTTP row with structured data opens the detail modal
    fireEvent.click(rowMessage);
    const dataTab = await screen.findByRole('button', {
      name: /settings:diagnosticLogsPanel\.tab-data/,
    });
    fireEvent.click(dataTab);
    expect(await screen.findByText(/"code": "E_TEST"/)).toBeInTheDocument();

    // Close modal
    fireEvent.keyDown(document, { key: 'Escape' });

    // Type a search query that matches nothing
    const searchInput = screen.getByLabelText('diagnosticLogsPanel.search-log-modules-or-messages');
    fireEvent.change(searchInput, { target: { value: 'nonexistent-query-xyz' } });

    expect(screen.getByText('diagnosticLogsPanel.no-matching-logs')).toBeInTheDocument();

    // Click empty-state reset filters button
    const resetBtn = screen.getByRole('button', {
      name: /settings:diagnosticLogsPanel\.reset-filters/,
    });
    fireEvent.click(resetBtn);

    expect(searchInput).toHaveValue('');
    expect(screen.getByText('Main journal warning')).toBeInTheDocument();
  });

  it('shows toast on bundle export success and stays silent on cancel', async () => {
    render(
      <KeepAliveViewActiveContext value={true}>
        <DiagnosticLogsPanel t={mockT} />
      </KeepAliveViewActiveContext>,
    );

    await screen.findByText('Main journal warning');

    const bundleBtn = screen.getByRole('button', {
      name: /diagnosticLogsPanel\.export-bundle/,
    });

    fireEvent.click(bundleBtn);

    await waitFor(() => {
      expect(dialogMocks.toast).toHaveBeenCalled();
    });
    expect(dialogMocks.toast).toHaveBeenCalledWith(expect.any(String), 'success');
    expect(diagnosticsExportBundleMock).toHaveBeenCalledTimes(1);

    dialogMocks.toast.mockClear();
    diagnosticsExportBundleMock.mockResolvedValueOnce({ success: false, canceled: true });

    fireEvent.click(bundleBtn);

    await waitFor(() => {
      expect(diagnosticsExportBundleMock).toHaveBeenCalledTimes(2);
    });
    expect(dialogMocks.toast).not.toHaveBeenCalled();
  });

  it('does not show copied state when clipboard write fails in log detail modal', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('Clipboard blocked'));
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    render(
      <KeepAliveViewActiveContext value={true}>
        <DiagnosticLogsPanel t={mockT} />
      </KeepAliveViewActiveContext>,
    );

    const mainEntry = await screen.findByText('Main journal warning');
    fireEvent.click(mainEntry);

    const copyBtn = await screen.findByRole('button', {
      name: 'settings:diagnosticLogsPanel.copy-json',
    });
    fireEvent.click(copyBtn);

    await waitFor(() => {
      expect(dialogMocks.toast).toHaveBeenCalledWith(
        'settings:diagnosticLogsPanel.copy-failed',
        'error',
      );
    });
    expect(
      screen.getByRole('button', { name: 'settings:diagnosticLogsPanel.copy-json' }),
    ).toBeInTheDocument();
  });

  it('reports partial error instead of success when desktop clear API is unavailable', async () => {
    window.electronAPI = {
      diagnostics: {
        read: diagnosticsReadMock,
        exportBundle: diagnosticsExportBundleMock,
      },
    } as unknown as Window['electronAPI'];

    render(
      <KeepAliveViewActiveContext value={true}>
        <DiagnosticLogsPanel t={mockT} />
      </KeepAliveViewActiveContext>,
    );

    await screen.findByText('Main journal warning');
    fireEvent.click(screen.getByRole('button', { name: 'diagnosticLogsPanel.source-main' }));
    fireEvent.click(screen.getByRole('button', { name: /diagnosticLogsPanel\.clear/ }));

    await waitFor(() => {
      expect(dialogMocks.toast).toHaveBeenCalledWith(
        'settings:diagnosticLogsPanel.clear-logs-partial-error',
        'error',
      );
    });
  });

  it('ignores in-flight copy completion after switching/unmounting log detail modal', async () => {
    let resolveCopy!: () => void;
    const writeText = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveCopy = resolve;
        }),
    );
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const { unmount } = render(
      <KeepAliveViewActiveContext value={true}>
        <DiagnosticLogsPanel t={mockT} />
      </KeepAliveViewActiveContext>,
    );

    fireEvent.click(await screen.findByText('Main journal warning'));
    const copyBtn = await screen.findByRole('button', {
      name: 'settings:diagnosticLogsPanel.copy-json',
    });
    fireEvent.click(copyBtn);
    unmount();

    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    await act(async () => {
      resolveCopy();
    });
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    setTimeoutSpy.mockRestore();
  });
});

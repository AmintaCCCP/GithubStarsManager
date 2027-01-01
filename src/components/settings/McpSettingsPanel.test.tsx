import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { McpSettingsPanel } from './McpSettingsPanel';
import { resolveMcpBaseUrl, type McpActions } from '../../features/settings/hooks/useMcpActions';

const mocks = vi.hoisted(() => ({
  isElectron: vi.fn(() => true),
  toast: vi.fn(),
  actions: {
    loading: false,
    saving: false,
    error: null,
    backendMode: false,
    backendUrl: null as string | null,
    vectorAvailable: null,
    endpoints: { streamableHttp: '/mcp', sse: '/sse', messages: '/messages' },
    runtimeState: { status: 'stopped', url: null, error: null },
    clearError: vi.fn(),
    refresh: vi.fn().mockResolvedValue(undefined),
    toggle: vi.fn().mockResolvedValue(undefined),
    retryLocalStart: vi.fn().mockResolvedValue(undefined),
    resetToken: vi.fn().mockResolvedValue(undefined),
  } as McpActions,
  mcpConfig: {
    enabled: false,
    host: '127.0.0.1',
    port: 3927,
    token: 'gsm_mcp_test_token',
  },
  setMcpConfig: vi.fn(),
}));

vi.mock('../../services/electronProxy', () => ({
  isElectron: () => mocks.isElectron(),
}));

vi.mock('../../hooks/useDialog', () => ({
  useDialog: () => ({ toast: mocks.toast }),
}));

vi.mock('../../features/settings/hooks/useMcpActions', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../features/settings/hooks/useMcpActions')>();
  return {
    ...actual,
    useMcpActions: () => mocks.actions,
  };
});

vi.mock('../../store/useAppStore', () => ({
  useAppStore: (selector: (s: unknown) => unknown) =>
    selector({
      mcpConfig: mocks.mcpConfig,
      setMcpConfig: mocks.setMcpConfig,
      language: 'en',
    }),
}));

const mockT = ((key: string) => key) as unknown as React.ComponentProps<
  typeof McpSettingsPanel
>['t'];

describe('resolveMcpBaseUrl', () => {
  it('resolves Electron backend mode from backend.backendUrl stripping /api and never returns file:// or null', () => {
    expect(
      resolveMcpBaseUrl({
        isElectronApp: true,
        backendMode: true,
        backendUrl: 'http://192.168.1.50:3001/api',
        host: '127.0.0.1',
        port: 3927,
        locationOrigin: 'file://',
      }),
    ).toBe('http://192.168.1.50:3001');

    expect(
      resolveMcpBaseUrl({
        isElectronApp: true,
        backendMode: true,
        backendUrl: 'https://stars.local:8443/sub/api/',
        host: '127.0.0.1',
        port: 3927,
        locationOrigin: 'null',
      }),
    ).toBe('https://stars.local:8443/sub');
  });

  it('falls back to browser http(s) origin when backendUrl is relative /api, and returns null on file:// without valid backendUrl', () => {
    expect(
      resolveMcpBaseUrl({
        isElectronApp: false,
        backendMode: true,
        backendUrl: '/api',
        host: '127.0.0.1',
        port: 3927,
        locationOrigin: 'http://localhost:5173',
      }),
    ).toBe('http://localhost:5173');

    expect(
      resolveMcpBaseUrl({
        isElectronApp: true,
        backendMode: true,
        backendUrl: '/api',
        host: '127.0.0.1',
        port: 3927,
        locationOrigin: 'file://',
      }),
    ).toBeNull();
  });

  it('uses runtimeUrl or configured host/port in Electron local mode', () => {
    expect(
      resolveMcpBaseUrl({
        isElectronApp: true,
        backendMode: false,
        backendUrl: null,
        host: '127.0.0.1',
        port: 3927,
        runtimeUrl: 'http://127.0.0.1:4000/mcp',
        locationOrigin: 'file://',
      }),
    ).toBe('http://127.0.0.1:4000');

    expect(
      resolveMcpBaseUrl({
        isElectronApp: true,
        backendMode: false,
        backendUrl: null,
        host: '127.0.0.1',
        port: 3927,
        runtimeUrl: null,
        locationOrigin: 'file://',
      }),
    ).toBe('http://127.0.0.1:3927');
  });
});

describe('McpSettingsPanel', () => {
  beforeEach(() => {
    mocks.isElectron.mockReturnValue(true);
    mocks.toast.mockClear();
    mocks.actions.retryLocalStart = vi.fn().mockResolvedValue(undefined);
    mocks.mcpConfig = {
      enabled: true,
      host: '127.0.0.1',
      port: 3927,
      token: 'gsm_mcp_test_token',
    };
    mocks.actions.backendMode = false;
    mocks.actions.backendUrl = null;
    mocks.actions.error = null;
    mocks.actions.saving = false;
    mocks.actions.loading = false;
    mocks.actions.runtimeState = { status: 'stopped', url: null, error: null };
  });

  it('shows start-failed state, error banner, inline retry button, and disables copy buttons when local MCP fails to start', () => {
    mocks.actions.runtimeState = {
      status: 'error',
      url: null,
      error: 'EADDRINUSE: port 3927 is already in use',
    };

    render(<McpSettingsPanel t={mockT} />);

    expect(screen.getByText('EADDRINUSE: port 3927 is already in use')).toBeInTheDocument();

    const retryButton = screen.getByRole('button', {
      name: /settings:mcpSettingsPanel\.retry-start/,
    });
    fireEvent.click(retryButton);
    expect(mocks.actions.retryLocalStart).toHaveBeenCalledTimes(1);

    const copyJsonButton = screen.getByRole('button', {
      name: /mcpSettingsPanel\.copy-json/,
    });
    expect(copyJsonButton).toBeDisabled();
  });

  it('enables copy buttons and hides readiness warning when local MCP is running with a valid token', () => {
    mocks.actions.runtimeState = {
      status: 'running',
      url: 'http://127.0.0.1:3927/mcp',
      error: null,
    };

    render(<McpSettingsPanel t={mockT} />);

    const copyJsonButton = screen.getByRole('button', {
      name: /mcpSettingsPanel\.copy-json/,
    });
    expect(copyJsonButton).not.toBeDisabled();
    expect(
      screen.queryByRole('button', { name: /settings:mcpSettingsPanel\.retry-start/ }),
    ).not.toBeInTheDocument();
  });

  it('disables copy buttons when Electron backend mode has no valid HTTP(S) base URL', () => {
    mocks.actions.backendMode = true;
    mocks.actions.backendUrl = '/api';

    const originalLocation = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, origin: 'file://' },
    });

    try {
      render(<McpSettingsPanel t={mockT} />);
      const copyJsonButton = screen.getByRole('button', {
        name: /mcpSettingsPanel\.copy-json/,
      });
      expect(copyJsonButton).toBeDisabled();
    } finally {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: originalLocation,
      });
    }
  });

  it('masks MCP token in client config diff preview lines when showToken is off', () => {
    mocks.actions.previewData = {
      ok: true,
      clientId: 'claude-desktop',
      clientName: 'Claude Desktop',
      configPath: '/tmp/claude_desktop_config.json',
      backupPath: '/tmp/claude_desktop_config.json.bak',
      diffLines: [
        { type: 'context', text: '"env": {' },
        { type: 'added', text: '  "GSM_MCP_TOKEN": "gsm_mcp_test_token"' },
      ],
    };

    try {
      render(<McpSettingsPanel t={mockT} />);
      expect(screen.getByText(/GSM_MCP_TOKEN.*••••••••/)).toBeInTheDocument();
      expect(screen.queryByText(/gsm_mcp_test_token/)).not.toBeInTheDocument();
      const dialog = screen.getByTestId('mcp-diff-preview-modal');
      expect(dialog.className).toContain('max-w-3xl');
      expect(screen.getByTestId('modal-footer')).toBeInTheDocument();
    } finally {
      mocks.actions.previewData = null;
    }
  });

  it('renders loading skeleton, error state with retry, and empty state in client wizard grid', () => {
    const detectClients = vi.fn().mockResolvedValue([]);
    mocks.actions.detectClients = detectClients;
    mocks.actions.clients = [];
    mocks.actions.clientsLoading = true;
    mocks.actions.clientsError = null;

    const { rerender } = render(<McpSettingsPanel t={mockT} />);
    expect(screen.getByTestId('mcp-clients-skeleton')).toBeInTheDocument();

    mocks.actions.clientsLoading = false;
    mocks.actions.clientsError = 'IPC failed';
    rerender(<McpSettingsPanel t={mockT} />);
    expect(screen.getByTestId('mcp-clients-error')).toHaveTextContent('IPC failed');

    mocks.actions.clientsError = null;
    rerender(<McpSettingsPanel t={mockT} />);
    expect(screen.getByTestId('mcp-clients-empty')).toBeInTheDocument();

    // Cleanup
    mocks.actions.clients = [];
    mocks.actions.clientsLoading = false;
    mocks.actions.clientsError = null;
  });

  it('converges button hierarchy, renders outdated reasons, and sets aria-label on icon-only folder buttons', () => {
    mocks.actions.runtimeState = {
      status: 'running',
      url: 'http://127.0.0.1:3927/mcp',
      error: null,
    };
    mocks.actions.bridgeRuntime = {
      available: true,
      command: '/opt/homebrew/bin/node',
      source: 'common_path',
      error: null,
    };
    mocks.actions.clients = [
      {
        id: 'claude-desktop',
        name: 'Claude Desktop',
        installed: true,
        configPath: '/tmp/claude.json',
        configDir: '/tmp',
        configDirExists: true,
        recommendedTransport: 'stdio',
        status: 'token_outdated',
        outdatedReasons: ['url', 'redact_sensitive'],
      },
      {
        id: 'windsurf',
        name: 'Windsurf',
        installed: false,
        configPath: '/tmp/windsurf/mcp_config.json',
        configDir: '/tmp/windsurf',
        configDirExists: false,
        recommendedTransport: 'stdio',
        status: 'not_installed',
        outdatedReasons: [],
      },
    ];

    try {
      render(<McpSettingsPanel t={mockT} />);

      const syncAllBtn = screen.getByTestId('mcp-sync-all-outdated-btn');
      expect(syncAllBtn).toHaveAttribute('data-ui-variant', 'primary');

      const updateBtn = screen.getByRole('button', {
        name: /settings:mcpSettingsPanel\.update-client-config/,
      });
      expect(updateBtn).toHaveAttribute('data-ui-variant', 'outline');

      const setupBtn = screen.getByRole('button', {
        name: /settings:mcpSettingsPanel\.one-click-setup/,
      });
      expect(setupBtn).toHaveAttribute('data-ui-variant', 'ghost');

      const folderButtons = screen.getAllByRole('button', {
        name: /settings:mcpSettingsPanel\.open-config-dir-for-client/,
      });
      expect(folderButtons).toHaveLength(2);
      expect(folderButtons[0]).toHaveAttribute('data-ui-size', 'icon-sm');
    } finally {
      mocks.actions.clients = [];
      mocks.actions.bridgeRuntime = null;
    }
  });

  it('uses draft state for Host input and commits normalized value on blur or Enter', () => {
    mocks.setMcpConfig.mockClear();
    const scheduleDetectClients = vi.fn();
    mocks.actions.scheduleDetectClients = scheduleDetectClients;

    render(<McpSettingsPanel t={mockT} />);
    const hostInput = screen.getByLabelText('mcpSettingsPanel.host') as HTMLInputElement;

    fireEvent.change(hostInput, { target: { value: '0.0.0.0' } });
    expect(mocks.setMcpConfig).not.toHaveBeenCalled();

    fireEvent.blur(hostInput);
    expect(hostInput.value).toBe('127.0.0.1');
    expect(mocks.setMcpConfig).not.toHaveBeenCalled();

    mocks.mcpConfig = { ...mocks.mcpConfig, host: 'localhost' };
    fireEvent.change(hostInput, { target: { value: 'localhost' } });
    fireEvent.keyDown(hostInput, { key: 'Enter' });
    expect(hostInput.value).toBe('127.0.0.1');
    expect(mocks.setMcpConfig).toHaveBeenCalledWith({ host: '127.0.0.1' });
    expect(scheduleDetectClients).toHaveBeenCalledTimes(1);
  });

  it('defers Port commits to blur/Enter and schedules client redetect after commit', () => {
    mocks.setMcpConfig.mockClear();
    const scheduleDetectClients = vi.fn();
    mocks.actions.scheduleDetectClients = scheduleDetectClients;

    render(<McpSettingsPanel t={mockT} />);
    const portInput = screen.getByLabelText('mcpSettingsPanel.port') as HTMLInputElement;

    fireEvent.change(portInput, { target: { value: '4000' } });
    expect(portInput.value).toBe('4000');
    expect(mocks.setMcpConfig).not.toHaveBeenCalled();
    expect(scheduleDetectClients).not.toHaveBeenCalled();

    fireEvent.blur(portInput);
    expect(mocks.setMcpConfig).toHaveBeenCalledWith({ port: 4000 });
    expect(scheduleDetectClients).toHaveBeenCalledTimes(1);
  });

  it('disables the config folder button and shows the missing-folder hint when configDirExists is false', () => {
    mocks.actions.clients = [
      {
        id: 'cursor',
        name: 'Cursor',
        installed: true,
        configPath: '/tmp/missing/mcp.json',
        configDir: '/tmp/missing',
        configDirExists: false,
        recommendedTransport: 'stdio',
        status: 'not_configured',
        outdatedReasons: [],
      },
    ];
    try {
      const { rerender } = render(<McpSettingsPanel t={mockT} />);
      const folderButton = screen.getByRole('button', {
        name: 'settings:mcpSettingsPanel.open-config-dir-for-client',
      });
      expect(folderButton).toBeDisabled();
      expect(
        screen.getByText('settings:mcpSettingsPanel.config-dir-not-created'),
      ).toBeInTheDocument();

      mocks.actions.clients = [
        { ...mocks.actions.clients[0], configDirExists: true, status: 'configured' },
      ];
      rerender(<McpSettingsPanel t={mockT} />);
      expect(
        screen.getByRole('button', {
          name: 'settings:mcpSettingsPanel.open-config-dir-for-client',
        }),
      ).not.toBeDisabled();
      expect(
        screen.queryByText('settings:mcpSettingsPanel.config-dir-not-created'),
      ).not.toBeInTheDocument();
    } finally {
      mocks.actions.clients = [];
    }
  });

  it('keeps the latest copied check-mark and cleans up its timer on unmount', async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    mocks.actions.runtimeState = {
      status: 'running',
      url: 'http://127.0.0.1:3927/mcp',
      error: null,
    };

    try {
      const { unmount } = render(<McpSettingsPanel t={mockT} />);
      const copyHttpBtn = screen.getByRole('button', {
        name: 'mcpSettingsPanel.copy-streamable-http-url',
      });
      const copySseBtn = screen.getByRole('button', {
        name: 'mcpSettingsPanel.copy-sse-url',
      });

      await act(async () => {
        fireEvent.click(copyHttpBtn);
        await Promise.resolve();
      });
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      await act(async () => {
        fireEvent.click(copySseBtn);
        await Promise.resolve();
      });
      await act(async () => {
        vi.advanceTimersByTime(500);
      });
      expect(copySseBtn.querySelector('.text-status-green')).not.toBeNull();

      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      expect(copySseBtn.querySelector('.text-status-green')).toBeNull();

      await act(async () => {
        fireEvent.click(copyHttpBtn);
        await Promise.resolve();
      });
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders nearby readiness banner with one-click enable button in wizard section when stopped', () => {
    mocks.mcpConfig = { ...mocks.mcpConfig, enabled: false };
    mocks.actions.runtimeState = { status: 'stopped', url: null, error: null };
    mocks.actions.toggle = vi.fn().mockResolvedValue(undefined);

    render(<McpSettingsPanel t={mockT} />);
    expect(screen.getByTestId('mcp-wizard-readiness-notice')).toBeInTheDocument();

    const enableBtn = screen.getByRole('button', {
      name: /settings:mcpSettingsPanel\.enable-mcp-service-action/,
    });
    fireEvent.click(enableBtn);
    expect(mocks.actions.toggle).toHaveBeenCalledWith(true);
  });

  it('shows success check icon after copying Streamable HTTP and SSE URLs', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    mocks.actions.runtimeState = {
      status: 'running',
      url: 'http://127.0.0.1:3927/mcp',
      error: null,
    };

    render(<McpSettingsPanel t={mockT} />);

    const copyHttpBtn = screen.getByRole('button', {
      name: 'mcpSettingsPanel.copy-streamable-http-url',
    });
    await act(async () => {
      fireEvent.click(copyHttpBtn);
      await Promise.resolve();
    });
    expect(copyHttpBtn.querySelector('.text-status-green')).not.toBeNull();

    const copySseBtn = screen.getByRole('button', {
      name: 'mcpSettingsPanel.copy-sse-url',
    });
    await act(async () => {
      fireEvent.click(copySseBtn);
      await Promise.resolve();
    });
    expect(copySseBtn.querySelector('.text-status-green')).not.toBeNull();
  });
});

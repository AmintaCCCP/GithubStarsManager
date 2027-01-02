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

  it('disables redactSensitive toggle with hint when neither desktop local nor backend mode is active', () => {
    mocks.isElectron.mockReturnValue(false);
    mocks.actions.backendMode = false;
    try {
      render(<McpSettingsPanel t={mockT} />);

      const redactSwitch = screen.getByRole('switch', {
        name: 'settings:mcpSettingsPanel.redact-sensitive-title',
      });
      expect(redactSwitch).toBeDisabled();
      expect(
        screen.getByText('settings:mcpSettingsPanel.redact-sensitive-unavailable-hint'),
      ).toBeInTheDocument();
    } finally {
      mocks.isElectron.mockReturnValue(true);
    }
  });

  it('renders tool domain switches, write policy radiogroup, pending approvals, and undoable history', () => {
    const setDomainEnabled = vi.fn().mockResolvedValue(undefined);
    const setWritePolicy = vi.fn().mockResolvedValue(undefined);
    const approvePendingRequest = vi.fn().mockResolvedValue(undefined);
    const rejectPendingRequest = vi.fn().mockResolvedValue(undefined);
    const undoCurationHistory = vi.fn().mockResolvedValue(undefined);

    mocks.mcpConfig = {
      ...mocks.mcpConfig,
      enabled: true,
    };
    mocks.actions = {
      ...mocks.actions,
      runtimeState: { status: 'running', url: 'http://127.0.0.1:3927/mcp', error: null },
      domains: {
        repos: true,
        releases: true,
        snippets: true,
        localWorkspace: true,
        curationWrite: true,
      },
      writePolicy: 'confirm',
      setDomainEnabled,
      setWritePolicy,
      approvePendingRequest,
      rejectPendingRequest,
      undoCurationHistory,
      pendingApprovals: [
        {
          id: 'appr-1',
          tool: 'gsm_update_repo_curation',
          createdAt: '2026-01-01T00:00:00.000Z',
          targetId: '1',
          targetLabel: 'acme/demo',
          summary: 'Update custom notes',
          diff: [{ field: 'custom_notes', before: 'old', after: 'new' }],
        },
      ],
      curationHistory: [
        {
          id: 'hist-1',
          tool: 'gsm_update_repo_curation',
          appliedAt: '2026-01-01T00:05:00.000Z',
          targetId: '1',
          targetLabel: 'acme/demo',
          summary: 'Applied notes update',
          diff: [{ field: 'custom_notes', before: 'old', after: 'new' }],
          undone: false,
        },
      ],
    };

    render(<McpSettingsPanel t={mockT} />);

    // Toggle releases domain off
    const releasesSwitch = screen.getByTestId('mcp-domain-switch-releases');
    fireEvent.click(releasesSwitch);
    expect(setDomainEnabled).toHaveBeenCalledWith('releases', false);

    // Switch write policy to safe_auto
    fireEvent.click(screen.getByTestId('mcp-write-policy-safe_auto'));
    expect(setWritePolicy).toHaveBeenCalledWith('safe_auto');

    // Approve & reject pending write
    fireEvent.click(screen.getByTestId('mcp-approve-btn-appr-1'));
    expect(approvePendingRequest).toHaveBeenCalledWith('appr-1');
    fireEvent.click(screen.getByTestId('mcp-reject-btn-appr-1'));
    expect(rejectPendingRequest).toHaveBeenCalledWith('appr-1');

    // Open history list and undo history item
    fireEvent.click(screen.getByTestId('mcp-curation-history-toggle'));
    fireEvent.click(screen.getByTestId('mcp-undo-btn-hist-1'));
    expect(undoCurationHistory).toHaveBeenCalledWith('hist-1');
  });

  it('ignores Enter on hostInput during IME composition and commits on normal Enter', () => {
    const invalidateBridgeTestResult = vi.fn();
    mocks.mcpConfig = { ...mocks.mcpConfig, host: 'localhost' };
    mocks.actions.invalidateBridgeTestResult = invalidateBridgeTestResult;

    render(<McpSettingsPanel t={mockT} />);
    const hostInput = screen.getByDisplayValue('localhost');
    fireEvent.change(hostInput, { target: { value: '127.0.0.1' } });

    // During IME composition: should NOT commit
    fireEvent.keyDown(hostInput, { key: 'Enter', isComposing: true });
    expect(mocks.setMcpConfig).not.toHaveBeenCalled();

    // Normal Enter: commits host and invalidates bridge test result
    fireEvent.keyDown(hostInput, { key: 'Enter', isComposing: false });
    expect(mocks.setMcpConfig).toHaveBeenCalledWith({ host: '127.0.0.1' });
    expect(invalidateBridgeTestResult).toHaveBeenCalled();
  });

  it('deduplicates readinessHint in local Electron mode and hides token-reset prompt for url-only outdated clients', () => {
    mocks.mcpConfig = { ...mocks.mcpConfig, enabled: false };
    mocks.actions = {
      ...mocks.actions,
      backendMode: false,
      runtimeState: { status: 'stopped', url: null, error: null },
      tokenJustReset: true,
      clients: [
        {
          id: 'cursor',
          name: 'Cursor',
          installed: true,
          configPath: '/tmp/cursor.json',
          configDir: '/tmp',
          recommendedTransport: 'stdio',
          status: 'token_outdated',
          outdatedReasons: ['url'],
        },
      ],
    };

    render(<McpSettingsPanel t={mockT} />);
    // Only the wizard readiness notice is rendered (not duplicated in Connection section)
    expect(screen.getAllByText('settings:mcpSettingsPanel.ready-hint-not-running')).toHaveLength(1);
    // Token-reset prompt is NOT shown because outdatedReasons only contains 'url'
    expect(screen.queryByText('settings:mcpSettingsPanel.token-reset-sync-prompt')).toBeNull();
  });

  it('locks diff preview modal close and Cancel button while applying client config', () => {
    const clearPreview = vi.fn();
    mocks.actions = {
      ...mocks.actions,
      clearPreview,
      applyingClientIds: new Set(['cursor']),
      previewData: {
        ok: true,
        clientId: 'cursor',
        clientName: 'Cursor',
        configPath: '/tmp/cursor.json',
        diffLines: [{ type: 'added', text: '"mcpServers": {}' }],
      },
    };

    render(<McpSettingsPanel t={mockT} />);
    const cancelBtn = screen.getByRole('button', { name: 'common:githubStatus.cancel' });
    expect(cancelBtn).toBeDisabled();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(clearPreview).not.toHaveBeenCalled();
  });

  it('disables confirm write policy with desktop-only badge in backend mode while allowing disabled and safe_auto', () => {
    const setWritePolicy = vi.fn().mockResolvedValue(undefined);
    mocks.isElectron.mockReturnValue(false);
    mocks.mcpConfig = { ...mocks.mcpConfig, enabled: true };
    mocks.actions = {
      ...mocks.actions,
      backendMode: true,
      backendUrl: 'http://localhost:3000/api',
      writePolicy: 'disabled',
      supportedWritePolicies: ['disabled', 'safe_auto'],
      setWritePolicy,
    };

    try {
      render(<McpSettingsPanel t={mockT} />);

      const confirmBtn = screen.getByTestId('mcp-write-policy-confirm');
      const disabledBtn = screen.getByTestId('mcp-write-policy-disabled');
      const safeAutoBtn = screen.getByTestId('mcp-write-policy-safe_auto');

      expect(confirmBtn).toBeDisabled();
      expect(confirmBtn).toHaveTextContent('settings:mcpSettingsPanel.domain-desktop-only-badge');
      expect(confirmBtn).toHaveTextContent(
        'settings:mcpSettingsPanel.write-policy-confirm-backend-hint',
      );
      expect(disabledBtn).not.toBeDisabled();
      expect(safeAutoBtn).not.toBeDisabled();
      expect(screen.queryByTestId('mcp-write-policy-legacy-confirm-notice')).toBeNull();

      fireEvent.click(confirmBtn);
      expect(setWritePolicy).not.toHaveBeenCalled();

      fireEvent.click(safeAutoBtn);
      expect(setWritePolicy).toHaveBeenCalledWith('safe_auto');
    } finally {
      mocks.isElectron.mockReturnValue(true);
    }
  });

  it('shows warning notice for legacy persisted confirm write policy in backend mode and allows switching away', () => {
    const setWritePolicy = vi.fn().mockResolvedValue(undefined);
    mocks.isElectron.mockReturnValue(false);
    mocks.mcpConfig = { ...mocks.mcpConfig, enabled: true };
    mocks.actions = {
      ...mocks.actions,
      backendMode: true,
      backendUrl: 'http://localhost:3000/api',
      writePolicy: 'confirm',
      supportedWritePolicies: ['disabled', 'safe_auto'],
      setWritePolicy,
    };

    try {
      render(<McpSettingsPanel t={mockT} />);

      const confirmBtn = screen.getByTestId('mcp-write-policy-confirm');
      expect(confirmBtn).toBeDisabled();
      expect(confirmBtn).toHaveAttribute('aria-checked', 'true');
      expect(screen.getByTestId('mcp-write-policy-legacy-confirm-notice')).toHaveTextContent(
        'settings:mcpSettingsPanel.write-policy-legacy-confirm-notice',
      );

      fireEvent.click(screen.getByTestId('mcp-write-policy-disabled'));
      expect(setWritePolicy).toHaveBeenCalledWith('disabled');
    } finally {
      mocks.isElectron.mockReturnValue(true);
    }
  });

  it('keeps confirm write policy enabled without desktop-only badge in Electron local mode', () => {
    const setWritePolicy = vi.fn().mockResolvedValue(undefined);
    mocks.isElectron.mockReturnValue(true);
    mocks.mcpConfig = { ...mocks.mcpConfig, enabled: true };
    mocks.actions = {
      ...mocks.actions,
      backendMode: false,
      writePolicy: 'disabled',
      supportedWritePolicies: ['disabled', 'confirm', 'safe_auto'],
      setWritePolicy,
    };

    render(<McpSettingsPanel t={mockT} />);

    const confirmBtn = screen.getByTestId('mcp-write-policy-confirm');
    expect(confirmBtn).not.toBeDisabled();
    expect(confirmBtn).toHaveTextContent('settings:mcpSettingsPanel.write-policy-confirm-hint');
    expect(confirmBtn).not.toHaveTextContent('settings:mcpSettingsPanel.domain-desktop-only-badge');
    expect(screen.queryByTestId('mcp-write-policy-legacy-confirm-notice')).toBeNull();

    fireEvent.click(confirmBtn);
    expect(setWritePolicy).toHaveBeenCalledWith('confirm');
  });

  it('disables safe_auto when backend supportedWritePolicies only allows disabled, without desktop-only badge or confirm warning', () => {
    const setWritePolicy = vi.fn().mockResolvedValue(undefined);
    mocks.isElectron.mockReturnValue(false);
    mocks.mcpConfig = { ...mocks.mcpConfig, enabled: true };
    mocks.actions = {
      ...mocks.actions,
      backendMode: true,
      backendUrl: 'http://localhost:3000/api',
      writePolicy: 'safe_auto',
      supportedWritePolicies: ['disabled'],
      setWritePolicy,
    };

    try {
      render(<McpSettingsPanel t={mockT} />);

      const disabledBtn = screen.getByTestId('mcp-write-policy-disabled');
      const confirmBtn = screen.getByTestId('mcp-write-policy-confirm');
      const safeAutoBtn = screen.getByTestId('mcp-write-policy-safe_auto');

      expect(disabledBtn).not.toBeDisabled();
      expect(confirmBtn).toBeDisabled();
      expect(confirmBtn).toHaveTextContent('settings:mcpSettingsPanel.domain-desktop-only-badge');
      expect(confirmBtn).toHaveTextContent(
        'settings:mcpSettingsPanel.write-policy-confirm-backend-hint',
      );
      expect(safeAutoBtn).toBeDisabled();
      expect(safeAutoBtn).not.toHaveTextContent(
        'settings:mcpSettingsPanel.domain-desktop-only-badge',
      );
      expect(safeAutoBtn).toHaveTextContent(
        'settings:mcpSettingsPanel.write-policy-safe-auto-hint',
      );
      expect(screen.queryByTestId('mcp-write-policy-legacy-confirm-notice')).toBeNull();

      fireEvent.click(safeAutoBtn);
      expect(setWritePolicy).not.toHaveBeenCalled();

      fireEvent.click(disabledBtn);
      expect(setWritePolicy).toHaveBeenCalledWith('disabled');
    } finally {
      mocks.isElectron.mockReturnValue(true);
    }
  });
});

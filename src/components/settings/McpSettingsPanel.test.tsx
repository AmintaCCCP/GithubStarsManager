import { fireEvent, render, screen } from '@testing-library/react';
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
    } finally {
      mocks.actions.previewData = null;
    }
  });
});

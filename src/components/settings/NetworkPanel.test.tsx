import { makeT } from '../../i18n/useT';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NetworkPanel } from './NetworkPanel';
import { SettingsDirtyContext, type SettingsDirtyRegistration } from './SettingsDirtyContext';

const mocks = vi.hoisted(() => ({ useNetworkActions: vi.fn() }));

vi.mock('../../features/settings/hooks/useNetworkActions', () => ({
  useNetworkActions: mocks.useNetworkActions,
}));

const baseActions = () => ({
  canUseProxy: true,
  canConfigureDownloadDir: false,
  downloadDirInfo: null as { downloadDir: string; defaultDir: string; isCustom: boolean } | null,
  isUpdatingDownloadDir: false,
  downloadDirError: null as string | null,
  form: {
    enabled: true,
    type: 'http' as const,
    host: '127.0.0.1',
    port: 7890,
    username: 'stored-user',
    password: undefined,
  },
  rpcForm: { enabled: false, host: '', port: 6800, secret: '' },
  testing: false,
  saving: false,
  isProxyToggling: false,
  testResult: null,
  rpcTesting: false,
  rpcSaving: false,
  isRpcToggling: false,
  rpcTestResult: null,
  hasStoredSecret: false,
  isFormValid: true,
  isRpcFormValid: true,
  hasProxyChanges: false,
  hasRpcChanges: false,
  setForm: vi.fn(),
  setRpcForm: vi.fn(),
  clearStoredSecret: vi.fn(),
  resetDrafts: vi.fn(),
  validateProxy: vi.fn(() => ({})),
  validateRpc: vi.fn(() => ({})),
  saveProxy: vi.fn().mockResolvedValue(true),
  testProxy: vi.fn(),
  toggleProxy: vi.fn(),
  saveRpc: vi.fn().mockResolvedValue(true),
  testRpc: vi.fn(),
  toggleRpc: vi.fn(),
  selectDownloadDir: vi.fn(),
  resetDownloadDir: vi.fn(),
});

describe('NetworkPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.useNetworkActions.mockReturnValue(baseActions());
  });

  it('automatically expands proxy authentication when restored credentials exist', () => {
    render(<NetworkPanel t={makeT('en', 'app')} />);

    expect(screen.getByLabelText('Username')).toHaveValue('stored-user');
  });

  it('keeps Save clickable when dirty, shows inline errors on invalid host/port, and focuses first invalid field', async () => {
    const actions = baseActions();
    actions.form = { ...actions.form, host: '', port: 0 };
    actions.hasProxyChanges = true;
    actions.isFormValid = false;
    actions.validateProxy.mockReturnValue({
      proxyHost: 'Host is required',
      proxyPort: 'Port must be between 1 and 65535',
    });
    mocks.useNetworkActions.mockReturnValue(actions);

    let registered: SettingsDirtyRegistration | null = null;
    render(
      <SettingsDirtyContext
        value={{
          registerDirtyState: (entry) => {
            registered = entry;
          },
        }}
      >
        <NetworkPanel t={makeT('en', 'app')} />
      </SettingsDirtyContext>,
    );

    const saveButton = screen.getByRole('button', { name: 'Save' });
    expect(saveButton).toBeEnabled();

    fireEvent.click(saveButton);

    const hostInput = screen.getByLabelText('Host');
    const portInput = screen.getByLabelText('Port');
    expect(screen.getByText('Host is required')).toBeInTheDocument();
    expect(screen.getByText('Port must be between 1 and 65535')).toBeInTheDocument();
    expect(hostInput).toHaveAttribute('aria-invalid', 'true');
    expect(portInput).toHaveAttribute('aria-invalid', 'true');
    expect(portInput).toHaveAttribute('aria-describedby', 'proxy-port-error');
    expect(document.activeElement).toBe(hostInput);
    expect(actions.saveProxy).not.toHaveBeenCalled();

    let saved: boolean | void = true;
    await act(async () => {
      saved = await registered?.onSave?.();
    });
    expect(saved).toBe(false);
  });

  it('exposes polite status and assertive alert roles on proxy and rpc connection test notices', () => {
    const actions = {
      ...baseActions(),
      testResult: { success: true } as { success: boolean; error?: string },
      rpcForm: { enabled: true, host: '127.0.0.1', port: 6800, secret: '' },
      rpcTestResult: { success: false, error: 'RPC refused' } as {
        success: boolean;
        error?: string;
      },
    };
    mocks.useNetworkActions.mockReturnValue(actions);

    render(<NetworkPanel t={makeT('en', 'app')} />);

    const successNotice = screen.getByRole('status');
    expect(successNotice).toHaveAttribute('aria-live', 'polite');
    expect(successNotice).toHaveTextContent('Proxy connection successful');

    const errorNotice = screen.getByRole('alert');
    expect(errorNotice).toHaveAttribute('aria-live', 'assertive');
    expect(errorNotice).toHaveTextContent('RPC refused');
  });

  it('renders Release Download Directory settings when supported and wires select/reset buttons', () => {
    const actions = {
      ...baseActions(),
      canConfigureDownloadDir: true,
      downloadDirInfo: {
        downloadDir: '/Users/demo/CustomReleases',
        defaultDir: '/Users/demo/Downloads',
        isCustom: true,
      },
      downloadDirError: 'Directory is not writable',
    };
    mocks.useNetworkActions.mockReturnValue(actions);

    render(<NetworkPanel t={makeT('en', 'app')} />);

    expect(screen.getByTestId('release-download-dir-section')).toBeInTheDocument();
    expect(screen.getByTestId('release-download-dir-input')).toHaveValue(
      '/Users/demo/CustomReleases',
    );
    expect(screen.getByText('Directory is not writable')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('release-download-dir-select'));
    expect(actions.selectDownloadDir).toHaveBeenCalledTimes(1);

    const resetBtn = screen.getByTestId('release-download-dir-reset');
    expect(resetBtn).toBeEnabled();
    fireEvent.click(resetBtn);
    expect(actions.resetDownloadDir).toHaveBeenCalledTimes(1);
  });
});

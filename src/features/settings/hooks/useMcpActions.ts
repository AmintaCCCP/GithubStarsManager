import { useT } from '../../../i18n/useT';
import { useUserFacingError } from '../../../utils/userFacingError';
import { useCallback, useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../../../store/useAppStore';
import { useDialog } from '../../../hooks/useDialog';
import { backend } from '../../../services/backendAdapter';
import { isElectron } from '../../../services/electronProxy';

const generateLocalToken = (): string => {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  let binary = '';
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return `gsm_mcp_${btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
};

export interface McpActions {
  loading: boolean;
  saving: boolean;
  error: string | null;
  backendMode: boolean;
  vectorAvailable: boolean | null;
  endpoints: { streamableHttp: string; sse: string; messages: string };
  clearError: () => void;
  refresh: () => Promise<void>;
  toggle: (enabled: boolean) => Promise<void>;
  resetToken: () => Promise<void>;
}

/** Keeps MCP backend operations and token lifecycle away from the form view. */
export const useMcpActions = (): McpActions => {
  const t = useT('settings');
  const resolveError = useUserFacingError();
  const { mcpConfig, setMcpConfig } = useAppStore(
    useShallow((state) => ({
      mcpConfig: state.mcpConfig,
      setMcpConfig: state.setMcpConfig,
    })),
  );
  const { toast, confirm } = useDialog();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [backendMode, setBackendMode] = useState(false);
  const [vectorAvailable, setVectorAvailable] = useState<boolean | null>(null);
  const [endpoints, setEndpoints] = useState({
    streamableHttp: '/mcp',
    sse: '/sse',
    messages: '/messages',
  });

  const refreshFromBackend = useCallback(async () => {
    if (!backend.isAvailable) {
      setBackendMode(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const status = await backend.getMcpStatus();
      setBackendMode(true);
      setMcpConfig({ enabled: status.enabled, token: status.token });
      setEndpoints(status.endpoints);
      setVectorAvailable(status.vectorAvailable);
    } catch (reason) {
      console.error('Failed to refresh MCP status:', reason);
      setError(resolveError(reason));
    } finally {
      setLoading(false);
    }
  }, [resolveError, setMcpConfig]);

  useEffect(() => {
    void refreshFromBackend();
  }, [refreshFromBackend]);

  useEffect(() => {
    if (!backendMode && isElectron() && mcpConfig.enabled && !mcpConfig.token) {
      setMcpConfig({ token: generateLocalToken() });
    }
  }, [backendMode, mcpConfig.enabled, mcpConfig.token, setMcpConfig]);

  const toggle = useCallback(
    async (enabled: boolean) => {
      setSaving(true);
      setError(null);
      try {
        if (backendMode && backend.isAvailable) {
          const result = await backend.updateMcpConfig({ enabled });
          setMcpConfig({ enabled: result.enabled, token: result.token });
          setEndpoints(result.endpoints);
          toast(
            enabled
              ? t('useMcpActions.mcp-server-enabled')
              : t('useMcpActions.mcp-server-disabled'),
            'success',
          );
        } else if (isElectron()) {
          const token = enabled && !mcpConfig.token ? generateLocalToken() : mcpConfig.token;
          setMcpConfig({ enabled, token });
          toast(
            enabled
              ? t('useMcpActions.mcp-server-enabled-local')
              : t('useMcpActions.mcp-server-disabled'),
            'success',
          );
        } else {
          toast(t('useMcpActions.backend-or-desktop-client-required-for-mcp'), 'error');
        }
      } catch (reason) {
        console.error('Failed to update MCP config:', reason);
        setError(resolveError(reason));
        toast(t('useMcpActions.operation-failed'), 'error');
      } finally {
        setSaving(false);
      }
    },
    [backendMode, mcpConfig.token, resolveError, setMcpConfig, t, toast],
  );

  const resetToken = useCallback(async () => {
    if (!mcpConfig.enabled) {
      toast(t('useMcpActions.enable-mcp-before-resetting-the-token'), 'error');
      return;
    }
    const confirmed = await confirm(
      t('useMcpActions.reset-mcp-token'),
      t('useMcpActions.the-old-token-will-stop-working-immediately-upda'),
      { type: 'danger', confirmText: t('useMcpActions.reset-token') },
    );
    if (!confirmed) return;
    setSaving(true);
    try {
      if (backendMode && backend.isAvailable) {
        const result = await backend.updateMcpConfig({ resetToken: true, enabled: true });
        setMcpConfig({ token: result.token, enabled: result.enabled });
      } else {
        setMcpConfig({ token: generateLocalToken() });
      }
      toast(t('useMcpActions.token-reset'), 'success');
    } catch (reason) {
      console.error('Failed to reset MCP token:', reason);
      setError(resolveError(reason));
      toast(t('useMcpActions.reset-failed'), 'error');
    } finally {
      setSaving(false);
    }
  }, [backendMode, confirm, mcpConfig.enabled, resolveError, setMcpConfig, t, toast]);

  return {
    loading,
    saving,
    error,
    backendMode,
    vectorAvailable,
    endpoints,
    clearError: () => setError(null),
    refresh: refreshFromBackend,
    toggle,
    resetToken,
  };
};

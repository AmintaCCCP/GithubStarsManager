import { useT } from '../../../i18n/useT';
import { useUserFacingError } from '../../../utils/userFacingError';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../../../store/useAppStore';
import { useDialog } from '../../../hooks/useDialog';
import { backend } from '../../../services/backendAdapter';
import { isElectron } from '../../../services/electronProxy';
import { MCP_DEFAULT_PORT, normalizeMcpHost } from '../../../utils/mcpHost';
import {
  getMcpRuntimeState,
  subscribeMcpRuntimeState,
  syncMcpElectronBridgeNow,
  type McpRuntimeState,
} from '../../../services/mcpElectronBridge';

export function resolveMcpBaseUrl(options: {
  isElectronApp: boolean;
  backendMode: boolean;
  backendUrl: string | null;
  host: string;
  port: number;
  runtimeUrl?: string | null;
  locationOrigin?: string;
}): string | null {
  if (options.isElectronApp && !options.backendMode) {
    if (options.runtimeUrl) {
      try {
        const parsed = new URL(options.runtimeUrl);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          return parsed.origin;
        }
      } catch {
        // Fall through to configured loopback host/port.
      }
    }
    const host = normalizeMcpHost(options.host);
    return `http://${host}:${options.port || MCP_DEFAULT_PORT}`;
  }

  if (options.backendMode) {
    const rawBackend = (options.backendUrl || '').trim();
    if (rawBackend) {
      const stripped = rawBackend.replace(/\/api\/?$/, '');
      if (/^https?:\/\//i.test(stripped)) {
        try {
          const parsed = new URL(stripped);
          if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
            const pathname = parsed.pathname.replace(/\/+$/, '');
            return `${parsed.origin}${pathname}`;
          }
        } catch {
          // Ignore malformed backend URL and fall through.
        }
      }
    }
  }

  const origin = (options.locationOrigin || '').trim();
  if (/^https?:\/\//i.test(origin)) {
    try {
      const parsed = new URL(origin);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.origin;
      }
    } catch {
      return null;
    }
  }

  return null;
}

const generateLocalToken = (): string => {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  let binary = '';
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return `gsm_mcp_${btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
};

import type {
  ElectronMcpBridgeTestResult,
  ElectronMcpClientInfo,
  ElectronMcpConfigPreview,
} from '../../../types/electron-desktop-extensions';

export interface McpActions {
  loading: boolean;
  saving: boolean;
  error: string | null;
  backendMode: boolean;
  backendUrl: string | null;
  vectorAvailable: boolean | null;
  endpoints: { streamableHttp: string; sse: string; messages: string };
  runtimeState: McpRuntimeState;
  clients?: ElectronMcpClientInfo[];
  clientsLoading?: boolean;
  applyingClientId?: string | null;
  applyingClientIds?: Set<string>;
  testingBridge?: boolean;
  bridgeTestResult?: ElectronMcpBridgeTestResult | null;
  previewData?: ElectronMcpConfigPreview | null;
  tokenJustReset?: boolean;
  clearError: () => void;
  clearPreview?: () => void;
  refresh: () => Promise<void>;
  toggle: (enabled: boolean) => Promise<void>;
  retryLocalStart: () => Promise<void>;
  resetToken: () => Promise<void>;
  setRedactSensitive?: (enabled: boolean) => Promise<void>;
  detectClients?: () => Promise<ElectronMcpClientInfo[]>;
  previewClient?: (clientId: string) => Promise<ElectronMcpConfigPreview | null>;
  applyClient?: (clientId: string) => Promise<boolean>;
  syncOutdatedClients?: () => Promise<void>;
  testBridgeConnection?: () => Promise<ElectronMcpBridgeTestResult | null>;
  openClientConfigDir?: (dirPath: string) => Promise<void>;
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
  const [clients, setClients] = useState<ElectronMcpClientInfo[]>([]);
  const [clientsLoading, setClientsLoading] = useState(false);
  const [applyingClientIds, setApplyingClientIds] = useState<Set<string>>(() => new Set());
  const [testingBridge, setTestingBridge] = useState(false);
  const [bridgeTestResult, setBridgeTestResult] = useState<ElectronMcpBridgeTestResult | null>(
    null,
  );
  const [previewData, setPreviewData] = useState<ElectronMcpConfigPreview | null>(null);
  const [tokenJustReset, setTokenJustReset] = useState(false);
  const runtimeState = useSyncExternalStore(
    subscribeMcpRuntimeState,
    getMcpRuntimeState,
    getMcpRuntimeState,
  );
  const mountedRef = useRef(true);
  const detectRequestSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const applyingClientId =
    applyingClientIds.size > 0 ? (Array.from(applyingClientIds)[0] ?? null) : null;

  const detectClients = useCallback(async (): Promise<ElectronMcpClientInfo[]> => {
    if (backendMode || !isElectron() || !window.electronAPI?.mcp?.detectClients) {
      return [];
    }
    const requestSeq = ++detectRequestSeqRef.current;
    if (mountedRef.current) {
      setClientsLoading(true);
    }
    try {
      const res = await window.electronAPI.mcp.detectClients();
      if (!mountedRef.current || requestSeq !== detectRequestSeqRef.current) {
        return [];
      }
      if (res.ok && Array.isArray(res.clients)) {
        setClients(res.clients);
        return res.clients;
      }
      return [];
    } catch (reason) {
      console.error('Failed to detect MCP clients:', reason);
      return [];
    } finally {
      if (mountedRef.current && requestSeq === detectRequestSeqRef.current) {
        setClientsLoading(false);
      }
    }
  }, [backendMode]);

  const refreshFromBackend = useCallback(async () => {
    if (!backend.isAvailable) {
      if (mountedRef.current) {
        setBackendMode(false);
      }
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const status = await backend.getMcpStatus();
      setMcpConfig({ enabled: status.enabled, token: status.token });
      if (!mountedRef.current) return;
      setBackendMode(true);
      setEndpoints(status.endpoints);
      setVectorAvailable(status.vectorAvailable);
    } catch (reason) {
      console.error('Failed to refresh MCP status:', reason);
      if (mountedRef.current) {
        setError(resolveError(reason));
      }
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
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

  useEffect(() => {
    if (!backendMode && isElectron() && window.electronAPI?.mcp?.detectClients) {
      void detectClients();
    }
  }, [backendMode, detectClients]);

  const toggle = useCallback(
    async (enabled: boolean) => {
      setSaving(true);
      setError(null);
      try {
        if (backendMode && backend.isAvailable) {
          const result = await backend.updateMcpConfig({ enabled });
          setMcpConfig({ enabled: result.enabled, token: result.token });
          if (!mountedRef.current) return;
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
          const nextRuntime = await syncMcpElectronBridgeNow();
          if (!mountedRef.current) return;
          if (enabled) {
            if (nextRuntime.status === 'running') {
              toast(t('useMcpActions.mcp-server-enabled-local'), 'success');
              void detectClients();
            } else {
              const reason = nextRuntime.error || t('useMcpActions.mcp-start-failed');
              setError(reason);
              toast(t('useMcpActions.mcp-start-failed'), 'error');
            }
          } else {
            toast(t('useMcpActions.mcp-server-disabled'), 'success');
          }
        } else {
          toast(t('useMcpActions.backend-or-desktop-client-required-for-mcp'), 'error');
        }
      } catch (reason) {
        console.error('Failed to update MCP config:', reason);
        if (mountedRef.current) {
          setError(resolveError(reason));
          toast(t('useMcpActions.operation-failed'), 'error');
        }
      } finally {
        if (mountedRef.current) {
          setSaving(false);
        }
      }
    },
    [backendMode, detectClients, mcpConfig.token, resolveError, setMcpConfig, t, toast],
  );

  const retryLocalStart = useCallback(async () => {
    if (backendMode || !isElectron()) return;
    setSaving(true);
    setError(null);
    try {
      const nextRuntime = await syncMcpElectronBridgeNow();
      if (!mountedRef.current) return;
      if (nextRuntime.status === 'running') {
        toast(t('useMcpActions.mcp-server-enabled-local'), 'success');
      } else {
        const reason = nextRuntime.error || t('useMcpActions.mcp-start-failed');
        setError(reason);
        toast(t('useMcpActions.mcp-start-failed'), 'error');
      }
    } catch (reason) {
      console.error('Failed to retry local MCP start:', reason);
      if (mountedRef.current) {
        setError(resolveError(reason));
        toast(t('useMcpActions.mcp-start-failed'), 'error');
      }
    } finally {
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  }, [backendMode, resolveError, t, toast]);

  const setRedactSensitive = useCallback(
    async (enabled: boolean) => {
      setMcpConfig({ redactSensitive: enabled });
      if (!backendMode && isElectron()) {
        try {
          await syncMcpElectronBridgeNow();
        } catch (reason) {
          console.error('Failed to sync MCP redaction setting:', reason);
          if (mountedRef.current) {
            setError(resolveError(reason));
            toast(t('useMcpActions.operation-failed'), 'error');
          }
        }
      }
    },
    [backendMode, resolveError, setMcpConfig, t, toast],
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
    if (!confirmed || !mountedRef.current) return;
    setSaving(true);
    try {
      if (backendMode && backend.isAvailable) {
        const result = await backend.updateMcpConfig({ resetToken: true, enabled: true });
        setMcpConfig({ token: result.token, enabled: result.enabled });
        if (!mountedRef.current) return;
      } else {
        setMcpConfig({ token: generateLocalToken() });
        await syncMcpElectronBridgeNow();
        if (!mountedRef.current) return;
        setTokenJustReset(true);
        void detectClients();
      }
      toast(t('useMcpActions.token-reset'), 'success');
    } catch (reason) {
      console.error('Failed to reset MCP token:', reason);
      if (mountedRef.current) {
        setError(resolveError(reason));
        toast(t('useMcpActions.reset-failed'), 'error');
      }
    } finally {
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  }, [
    backendMode,
    confirm,
    detectClients,
    mcpConfig.enabled,
    resolveError,
    setMcpConfig,
    t,
    toast,
  ]);

  const previewClient = useCallback(
    async (clientId: string): Promise<ElectronMcpConfigPreview | null> => {
      if (backendMode || !isElectron() || !window.electronAPI?.mcp?.previewClientConfig) {
        return null;
      }
      try {
        const res = await window.electronAPI.mcp.previewClientConfig(clientId);
        if (mountedRef.current) {
          setPreviewData(res);
        }
        return res;
      } catch (reason) {
        console.error('Failed to preview MCP client config:', reason);
        if (mountedRef.current) {
          setError(resolveError(reason));
          toast(t('useMcpActions.operation-failed'), 'error');
        }
        return null;
      }
    },
    [backendMode, resolveError, t, toast],
  );

  const applyClient = useCallback(
    async (clientId: string): Promise<boolean> => {
      if (backendMode || !isElectron() || !window.electronAPI?.mcp?.applyClientConfig) {
        return false;
      }
      setApplyingClientIds((prev) => new Set(prev).add(clientId));
      try {
        const res = await window.electronAPI.mcp.applyClientConfig(clientId);
        if (!mountedRef.current) {
          return res.ok;
        }
        if (res.ok) {
          toast(t('mcpSettingsPanel.client-config-applied'), 'success');
          setPreviewData(null);
          await detectClients();
          return true;
        }
        toast(res.error || t('useMcpActions.operation-failed'), 'error');
        return false;
      } catch (reason) {
        console.error('Failed to apply MCP client config:', reason);
        if (mountedRef.current) {
          setError(resolveError(reason));
          toast(t('useMcpActions.operation-failed'), 'error');
        }
        return false;
      } finally {
        if (mountedRef.current) {
          setApplyingClientIds((prev) => {
            if (!prev.has(clientId)) return prev;
            const next = new Set(prev);
            next.delete(clientId);
            return next;
          });
        }
      }
    },
    [backendMode, detectClients, resolveError, t, toast],
  );

  const syncOutdatedClients = useCallback(async () => {
    const outdated = clients.filter((c) => c.status === 'token_outdated');
    for (const client of outdated) {
      await applyClient(client.id);
    }
    if (mountedRef.current) {
      setTokenJustReset(false);
    }
  }, [applyClient, clients]);

  const testBridgeConnection =
    useCallback(async (): Promise<ElectronMcpBridgeTestResult | null> => {
      if (backendMode || !isElectron() || !window.electronAPI?.mcp?.testBridgeConnection) {
        return null;
      }
      setTestingBridge(true);
      try {
        const res = await window.electronAPI.mcp.testBridgeConnection();
        if (!mountedRef.current) return res;
        setBridgeTestResult(res);
        if (res.ok) {
          toast(
            t('mcpSettingsPanel.bridge-test-success', {
              toolCount: res.toolCount ?? 0,
              latencyMs: res.latencyMs ?? 0,
            }),
            'success',
          );
        } else {
          toast(res.error || t('mcpSettingsPanel.bridge-test-failed'), 'error');
        }
        return res;
      } catch (reason) {
        console.error('Failed to test MCP bridge connection:', reason);
        if (mountedRef.current) {
          setError(resolveError(reason));
          toast(t('useMcpActions.operation-failed'), 'error');
        }
        return null;
      } finally {
        if (mountedRef.current) {
          setTestingBridge(false);
        }
      }
    }, [backendMode, resolveError, t, toast]);

  const openClientConfigDir = useCallback(
    async (dirPath: string) => {
      if (backendMode || !isElectron() || !window.electronAPI?.mcp?.openClientConfigDir) return;
      try {
        await window.electronAPI.mcp.openClientConfigDir(dirPath);
      } catch (reason) {
        console.error('Failed to open MCP client config directory:', reason);
        if (mountedRef.current) {
          setError(resolveError(reason));
          toast(t('useMcpActions.operation-failed'), 'error');
        }
      }
    },
    [backendMode, resolveError, t, toast],
  );

  return {
    loading,
    saving,
    error,
    backendMode,
    backendUrl: backend.backendUrl,
    vectorAvailable,
    endpoints,
    runtimeState,
    clients,
    clientsLoading,
    applyingClientId,
    applyingClientIds,
    testingBridge,
    bridgeTestResult,
    previewData,
    tokenJustReset,
    clearError: () => setError(null),
    clearPreview: () => setPreviewData(null),
    refresh: refreshFromBackend,
    toggle,
    retryLocalStart,
    resetToken,
    setRedactSensitive,
    detectClients,
    previewClient,
    applyClient,
    syncOutdatedClients,
    testBridgeConnection,
    openClientConfigDir,
  };
};

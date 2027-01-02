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
  ElectronMcpBridgeRuntimeInfo,
  ElectronMcpBridgeTestResult,
  ElectronMcpClientInfo,
  ElectronMcpConfigPreview,
} from '../../../types/electron-desktop-extensions';
import type {
  BackendMcpWriteApprovalPolicy,
  McpCurationHistoryItem,
  McpPendingApprovalItem,
  McpToolDomain,
  McpToolDomainConfig,
  McpWriteApprovalPolicy,
} from '../../../types';
import { localSnippetStorage } from '../../../services/localSnippetStorage';

const DEFAULT_MCP_DOMAINS: McpToolDomainConfig = {
  repos: true,
  releases: true,
  snippets: true,
  localWorkspace: true,
  curationWrite: false,
};

const DEFAULT_MCP_WRITE_POLICY: McpWriteApprovalPolicy = 'disabled';
const ALL_MCP_WRITE_POLICIES: readonly McpWriteApprovalPolicy[] = [
  'disabled',
  'confirm',
  'safe_auto',
] as const;
const DEFAULT_BACKEND_WRITE_POLICIES: readonly BackendMcpWriteApprovalPolicy[] = [
  'disabled',
  'safe_auto',
] as const;
const MCP_DOMAINS_STORAGE_KEY = 'gsm.mcp.domains.v1';
const MCP_WRITE_POLICY_STORAGE_KEY = 'gsm.mcp.writePolicy.v1';

function isBackendSupportedWritePolicy(policy: unknown): policy is BackendMcpWriteApprovalPolicy {
  return policy === 'disabled' || policy === 'safe_auto';
}

function normalizeBackendSupportedWritePolicies(
  policies?: readonly string[],
): BackendMcpWriteApprovalPolicy[] {
  if (!Array.isArray(policies) || policies.length === 0) {
    return [...DEFAULT_BACKEND_WRITE_POLICIES];
  }
  const filtered = policies.filter(isBackendSupportedWritePolicy);
  return filtered.length > 0 ? filtered : [...DEFAULT_BACKEND_WRITE_POLICIES];
}

function readStoredDomains(): McpToolDomainConfig {
  try {
    const raw = window.localStorage.getItem(MCP_DOMAINS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_MCP_DOMAINS };
    const parsed = JSON.parse(raw) as Partial<McpToolDomainConfig>;
    return {
      repos: typeof parsed.repos === 'boolean' ? parsed.repos : DEFAULT_MCP_DOMAINS.repos,
      releases:
        typeof parsed.releases === 'boolean' ? parsed.releases : DEFAULT_MCP_DOMAINS.releases,
      snippets:
        typeof parsed.snippets === 'boolean' ? parsed.snippets : DEFAULT_MCP_DOMAINS.snippets,
      localWorkspace:
        typeof parsed.localWorkspace === 'boolean'
          ? parsed.localWorkspace
          : DEFAULT_MCP_DOMAINS.localWorkspace,
      curationWrite:
        typeof parsed.curationWrite === 'boolean'
          ? parsed.curationWrite
          : DEFAULT_MCP_DOMAINS.curationWrite,
    };
  } catch {
    return { ...DEFAULT_MCP_DOMAINS };
  }
}

function readStoredWritePolicy(): McpWriteApprovalPolicy {
  try {
    const raw = window.localStorage.getItem(MCP_WRITE_POLICY_STORAGE_KEY);
    if (raw === 'disabled' || raw === 'confirm' || raw === 'safe_auto') {
      return raw;
    }
    return DEFAULT_MCP_WRITE_POLICY;
  } catch {
    return DEFAULT_MCP_WRITE_POLICY;
  }
}

export interface McpActions {
  loading: boolean;
  saving: boolean;
  error: string | null;
  backendMode: boolean;
  backendUrl: string | null;
  vectorAvailable: boolean | null;
  endpoints: { streamableHttp: string; sse: string; messages: string };
  runtimeState: McpRuntimeState;
  domains?: McpToolDomainConfig;
  writePolicy?: McpWriteApprovalPolicy;
  supportedWritePolicies?: McpWriteApprovalPolicy[];
  pendingApprovals?: McpPendingApprovalItem[];
  curationHistory?: McpCurationHistoryItem[];
  clients?: ElectronMcpClientInfo[];
  clientsLoading?: boolean;
  clientsError?: string | null;
  bridgeRuntime?: ElectronMcpBridgeRuntimeInfo | null;
  previewingClientId?: string | null;
  applyingClientId?: string | null;
  applyingClientIds?: Set<string>;
  testingBridge?: boolean;
  bridgeTestResult?: ElectronMcpBridgeTestResult | null;
  previewData?: ElectronMcpConfigPreview | null;
  tokenJustReset?: boolean;
  lastSyncFailedClients?: string[];
  clearError: () => void;
  clearPreview?: () => void;
  invalidateBridgeTestResult?: () => void;
  refresh: () => Promise<void>;
  toggle: (enabled: boolean) => Promise<void>;
  retryLocalStart: () => Promise<void>;
  resetToken: () => Promise<void>;
  setRedactSensitive?: (enabled: boolean) => Promise<void>;
  setDomainEnabled?: (domain: McpToolDomain, enabled: boolean) => Promise<void>;
  setWritePolicy?: (policy: McpWriteApprovalPolicy) => Promise<void>;
  approvePendingRequest?: (approvalId: string) => Promise<void>;
  rejectPendingRequest?: (approvalId: string) => Promise<void>;
  undoCurationHistory?: (historyId: string) => Promise<void>;
  detectClients?: () => Promise<ElectronMcpClientInfo[]>;
  scheduleDetectClients?: () => void;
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
  const { mcpConfig, setMcpConfig, updateRepository } = useAppStore(
    useShallow((state) => ({
      mcpConfig: state.mcpConfig,
      setMcpConfig: state.setMcpConfig,
      updateRepository: state.updateRepository,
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
  const [domains, setDomains] = useState<McpToolDomainConfig>(() => readStoredDomains());
  const [writePolicy, setWritePolicyState] = useState<McpWriteApprovalPolicy>(() =>
    readStoredWritePolicy(),
  );
  const [supportedWritePolicies, setSupportedWritePolicies] = useState<McpWriteApprovalPolicy[]>(
    () => [...ALL_MCP_WRITE_POLICIES],
  );
  const [pendingApprovals, setPendingApprovals] = useState<McpPendingApprovalItem[]>([]);
  const [curationHistory, setCurationHistory] = useState<McpCurationHistoryItem[]>([]);
  const [clients, setClients] = useState<ElectronMcpClientInfo[]>([]);
  const [clientsLoading, setClientsLoading] = useState(false);
  const [clientsError, setClientsError] = useState<string | null>(null);
  const [bridgeRuntime, setBridgeRuntime] = useState<ElectronMcpBridgeRuntimeInfo | null>(null);
  const [previewingClientId, setPreviewingClientId] = useState<string | null>(null);
  const [applyingClientIds, setApplyingClientIds] = useState<Set<string>>(() => new Set());
  const [testingBridge, setTestingBridge] = useState(false);
  const [bridgeTestResult, setBridgeTestResult] = useState<ElectronMcpBridgeTestResult | null>(
    null,
  );
  const [previewData, setPreviewData] = useState<ElectronMcpConfigPreview | null>(null);
  const [tokenJustReset, setTokenJustReset] = useState(false);
  const [lastSyncFailedClients, setLastSyncFailedClients] = useState<string[]>([]);
  const runtimeState = useSyncExternalStore(
    subscribeMcpRuntimeState,
    getMcpRuntimeState,
    getMcpRuntimeState,
  );
  const mountedRef = useRef(true);
  const syncInFlightRef = useRef(false);
  const detectRequestSeqRef = useRef(0);
  const detectDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tRef = useRef(t);
  const resolveErrorRef = useRef(resolveError);
  tRef.current = t;
  resolveErrorRef.current = resolveError;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (detectDebounceTimerRef.current) {
        clearTimeout(detectDebounceTimerRef.current);
        detectDebounceTimerRef.current = null;
      }
    };
  }, []);

  // Invalidate stale bridge self-test results whenever local MCP runtime is not running.
  useEffect(() => {
    if (!backendMode && runtimeState.status !== 'running') {
      setBridgeTestResult(null);
    }
  }, [backendMode, runtimeState.status]);

  const invalidateBridgeTestResult = useCallback(() => {
    setBridgeTestResult(null);
  }, []);

  const applyingClientId =
    applyingClientIds.size > 0 ? (Array.from(applyingClientIds)[0] ?? null) : null;

  const resolveLocalAdminBaseUrl = useCallback((): string | null => {
    if (backendMode || !isElectron() || runtimeState.status !== 'running') return null;
    return resolveMcpBaseUrl({
      isElectronApp: true,
      backendMode: false,
      backendUrl: null,
      host: mcpConfig.host,
      port: mcpConfig.port || MCP_DEFAULT_PORT,
      runtimeUrl: runtimeState.url,
    });
  }, [backendMode, mcpConfig.host, mcpConfig.port, runtimeState.status, runtimeState.url]);

  const syncLocalAdminPolicy = useCallback(
    async (nextDomains: McpToolDomainConfig, nextPolicy: McpWriteApprovalPolicy) => {
      const base = resolveLocalAdminBaseUrl();
      if (!base || !mcpConfig.token) return;
      try {
        await fetch(`${base}/mcp/admin/config`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${mcpConfig.token}`,
          },
          body: JSON.stringify({ domains: nextDomains, writePolicy: nextPolicy }),
        });
      } catch {
        // Non-fatal: will re-sync when server restarts or becomes reachable.
      }
    },
    [mcpConfig.token, resolveLocalAdminBaseUrl],
  );

  // Sync locally persisted domains & writePolicy to the local Electron MCP server when it starts.
  useEffect(() => {
    if (!backendMode && isElectron() && runtimeState.status === 'running' && mcpConfig.token) {
      void syncLocalAdminPolicy(domains, writePolicy);
    }
  }, [
    backendMode,
    domains,
    mcpConfig.token,
    runtimeState.status,
    syncLocalAdminPolicy,
    writePolicy,
  ]);

  const fetchLocalApprovals = useCallback(async () => {
    const base = resolveLocalAdminBaseUrl();
    if (!base || !mcpConfig.token) {
      if (mountedRef.current) {
        setPendingApprovals([]);
      }
      return;
    }
    try {
      const res = await fetch(`${base}/mcp/admin/approvals`, {
        headers: { Authorization: `Bearer ${mcpConfig.token}` },
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        pending?: McpPendingApprovalItem[];
        history?: McpCurationHistoryItem[];
      };
      if (!mountedRef.current) return;
      if (Array.isArray(data.pending)) setPendingApprovals(data.pending);
      if (Array.isArray(data.history)) setCurationHistory(data.history);
    } catch {
      // Ignore transient poll errors.
    }
  }, [mcpConfig.token, resolveLocalAdminBaseUrl]);

  useEffect(() => {
    if (
      backendMode ||
      !isElectron() ||
      runtimeState.status !== 'running' ||
      !domains.curationWrite ||
      writePolicy === 'disabled'
    ) {
      return;
    }
    void fetchLocalApprovals();
    const timer = setInterval(() => {
      void fetchLocalApprovals();
    }, 2500);
    return () => clearInterval(timer);
  }, [backendMode, domains.curationWrite, fetchLocalApprovals, runtimeState.status, writePolicy]);

  const detectClients = useCallback(async (): Promise<ElectronMcpClientInfo[]> => {
    if (backendMode || !isElectron() || !window.electronAPI?.mcp?.detectClients) {
      return [];
    }
    const requestSeq = ++detectRequestSeqRef.current;
    if (mountedRef.current) {
      setClientsLoading(true);
      setClientsError(null);
    }
    try {
      const res = await window.electronAPI.mcp.detectClients();
      if (!mountedRef.current || requestSeq !== detectRequestSeqRef.current) {
        return [];
      }
      if (res.ok && Array.isArray(res.clients)) {
        setClients(res.clients);
        setClientsError(null);
        const hasOutdatedTokenReason = res.clients.some(
          (client) =>
            client.status === 'token_outdated' &&
            (!Array.isArray(client.outdatedReasons) || client.outdatedReasons.includes('token')),
        );
        if (!hasOutdatedTokenReason) {
          setTokenJustReset(false);
        }
        if (res.bridgeRuntime !== undefined) {
          setBridgeRuntime(res.bridgeRuntime);
        }
        return res.clients;
      }
      setClientsError(res.error || tRef.current('mcpSettingsPanel.clients-detect-failed'));
      return [];
    } catch (reason) {
      console.error('Failed to detect MCP clients:', reason);
      if (mountedRef.current && requestSeq === detectRequestSeqRef.current) {
        setClientsError(resolveErrorRef.current(reason));
      }
      return [];
    } finally {
      if (mountedRef.current && requestSeq === detectRequestSeqRef.current) {
        setClientsLoading(false);
      }
    }
  }, [backendMode]);

  const scheduleDetectClients = useCallback(() => {
    if (backendMode || !isElectron() || !window.electronAPI?.mcp?.detectClients) {
      return;
    }
    if (detectDebounceTimerRef.current) {
      clearTimeout(detectDebounceTimerRef.current);
    }
    detectDebounceTimerRef.current = setTimeout(() => {
      detectDebounceTimerRef.current = null;
      if (!mountedRef.current) return;
      void (async () => {
        try {
          await syncMcpElectronBridgeNow();
        } catch (reason) {
          console.error('Failed to sync MCP config before redetecting clients:', reason);
        }
        if (mountedRef.current) {
          await detectClients();
        }
      })();
    }, 150);
  }, [backendMode, detectClients]);

  const refreshFromBackend = useCallback(async () => {
    if (!backend.isAvailable) {
      if (mountedRef.current) {
        setBackendMode(false);
        setSupportedWritePolicies([...ALL_MCP_WRITE_POLICIES]);
      }
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const status = await backend.getMcpStatus();
      setMcpConfig({
        enabled: status.enabled,
        token: status.token,
        ...(typeof status.redactSensitive === 'boolean'
          ? { redactSensitive: status.redactSensitive }
          : {}),
      });
      if (!mountedRef.current) return;
      setBackendMode(true);
      setEndpoints(status.endpoints);
      setVectorAvailable(status.vectorAvailable);
      setSupportedWritePolicies(
        normalizeBackendSupportedWritePolicies(status.supportedWritePolicies),
      );
      if (status.domains) {
        setDomains({ ...DEFAULT_MCP_DOMAINS, ...status.domains });
      }
      if (status.writePolicy) {
        setWritePolicyState(status.writePolicy);
      } else {
        setWritePolicyState(DEFAULT_MCP_WRITE_POLICY);
      }
    } catch (reason) {
      console.error('Failed to refresh MCP status:', reason);
      if (mountedRef.current) {
        setError(resolveErrorRef.current(reason));
      }
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [setMcpConfig]);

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
      if (!enabled) {
        setBridgeTestResult(null);
      }
      try {
        if (backendMode && backend.isAvailable) {
          const result = await backend.updateMcpConfig({ enabled });
          setMcpConfig({
            enabled: result.enabled,
            token: result.token,
            ...(typeof result.redactSensitive === 'boolean'
              ? { redactSensitive: result.redactSensitive }
              : {}),
          });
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
              setBridgeTestResult(null);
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
          setBridgeTestResult(null);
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
        setBridgeTestResult(null);
        const reason = nextRuntime.error || t('useMcpActions.mcp-start-failed');
        setError(reason);
        toast(t('useMcpActions.mcp-start-failed'), 'error');
      }
    } catch (reason) {
      console.error('Failed to retry local MCP start:', reason);
      if (mountedRef.current) {
        setBridgeTestResult(null);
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
      if (!backendMode && !isElectron()) {
        toast(t('useMcpActions.backend-or-desktop-client-required-for-mcp'), 'error');
        return;
      }
      const prevRedact = mcpConfig.redactSensitive !== false;
      setBridgeTestResult(null);
      setMcpConfig({ redactSensitive: enabled });
      if (backendMode && backend.isAvailable) {
        setSaving(true);
        setError(null);
        try {
          const result = await backend.updateMcpConfig({ redactSensitive: enabled });
          if (mountedRef.current && typeof result.redactSensitive === 'boolean') {
            setMcpConfig({ redactSensitive: result.redactSensitive });
          }
        } catch (reason) {
          console.error('Failed to persist MCP redaction setting:', reason);
          setMcpConfig({ redactSensitive: prevRedact });
          if (mountedRef.current) {
            setError(resolveError(reason));
            toast(t('useMcpActions.operation-failed'), 'error');
          }
        } finally {
          if (mountedRef.current) {
            setSaving(false);
          }
        }
        return;
      }
      if (!backendMode && isElectron()) {
        try {
          await syncMcpElectronBridgeNow();
          if (mountedRef.current) {
            scheduleDetectClients();
          }
        } catch (reason) {
          console.error('Failed to sync MCP redaction setting:', reason);
          setMcpConfig({ redactSensitive: prevRedact });
          if (mountedRef.current) {
            setError(resolveError(reason));
            toast(t('useMcpActions.operation-failed'), 'error');
          }
        }
      }
    },
    [
      backendMode,
      mcpConfig.redactSensitive,
      resolveError,
      scheduleDetectClients,
      setMcpConfig,
      t,
      toast,
    ],
  );

  const setDomainEnabled = useCallback(
    async (domain: McpToolDomain, enabled: boolean) => {
      const prevDomains = domains;
      const nextDomains: McpToolDomainConfig = { ...domains, [domain]: enabled };
      setBridgeTestResult(null);
      setDomains(nextDomains);
      if (backendMode && backend.isAvailable) {
        setSaving(true);
        setError(null);
        try {
          const res = await backend.updateMcpConfig({ domains: nextDomains });
          const resolvedDomains = res.domains
            ? { ...DEFAULT_MCP_DOMAINS, ...res.domains }
            : nextDomains;
          if (mountedRef.current) {
            setDomains(resolvedDomains);
          }
          try {
            window.localStorage.setItem(MCP_DOMAINS_STORAGE_KEY, JSON.stringify(resolvedDomains));
          } catch {
            // Ignore storage quota errors.
          }
        } catch (reason) {
          console.error('Failed to update MCP tool domain:', reason);
          if (mountedRef.current) {
            setDomains(prevDomains);
            setError(resolveError(reason));
            toast(t('useMcpActions.operation-failed'), 'error');
          }
        } finally {
          if (mountedRef.current) {
            setSaving(false);
          }
        }
        return;
      }
      try {
        window.localStorage.setItem(MCP_DOMAINS_STORAGE_KEY, JSON.stringify(nextDomains));
      } catch {
        // Ignore storage quota errors.
      }
      await syncLocalAdminPolicy(nextDomains, writePolicy);
    },
    [backendMode, domains, resolveError, syncLocalAdminPolicy, t, toast, writePolicy],
  );

  const setWritePolicy = useCallback(
    async (policy: McpWriteApprovalPolicy) => {
      if (backendMode && backend.isAvailable) {
        if (!isBackendSupportedWritePolicy(policy) || !supportedWritePolicies.includes(policy)) {
          toast(
            t(
              policy === 'confirm'
                ? 'mcpSettingsPanel.write-policy-confirm-desktop-only-toast'
                : 'mcpSettingsPanel.write-policy-backend-unsupported-toast',
            ),
            'error',
          );
          return;
        }
        const prevPolicy = writePolicy;
        setBridgeTestResult(null);
        setWritePolicyState(policy);
        setSaving(true);
        setError(null);
        try {
          const res = await backend.updateMcpConfig({ writePolicy: policy });
          const resolvedPolicy = res.writePolicy ?? policy;
          if (mountedRef.current) {
            setWritePolicyState(resolvedPolicy);
            if (res.supportedWritePolicies) {
              setSupportedWritePolicies(
                normalizeBackendSupportedWritePolicies(res.supportedWritePolicies),
              );
            }
          }
          try {
            window.localStorage.setItem(MCP_WRITE_POLICY_STORAGE_KEY, resolvedPolicy);
          } catch {
            // Ignore storage errors.
          }
        } catch (reason) {
          console.error('Failed to update MCP write policy:', reason);
          if (mountedRef.current) {
            setWritePolicyState(prevPolicy);
            setError(resolveError(reason));
            toast(t('useMcpActions.operation-failed'), 'error');
          }
        } finally {
          if (mountedRef.current) {
            setSaving(false);
          }
        }
        return;
      }
      setBridgeTestResult(null);
      setWritePolicyState(policy);
      try {
        window.localStorage.setItem(MCP_WRITE_POLICY_STORAGE_KEY, policy);
      } catch {
        // Ignore storage errors.
      }
      await syncLocalAdminPolicy(domains, policy);
    },
    [
      backendMode,
      domains,
      resolveError,
      supportedWritePolicies,
      syncLocalAdminPolicy,
      t,
      toast,
      writePolicy,
    ],
  );

  const mirrorCurationRecordToStore = useCallback(
    async (tool: string, targetId: string, statePayload?: Record<string, unknown> | null) => {
      if (tool === 'gsm_save_local_snippet') {
        if (statePayload === null) {
          try {
            await localSnippetStorage.deleteSnippet(String(targetId));
            await syncMcpElectronBridgeNow();
          } catch {
            // Best-effort local storage mirror.
          }
          return;
        }
        if (!statePayload) return;
        try {
          const rawName = String(statePayload.filename || statePayload.title || 'snippet');
          const code = String(statePayload.content ?? statePayload.code ?? '');
          const language = String(statePayload.language || 'Text');
          const filename = rawName.includes('.') ? rawName : `${rawName}.txt`;
          const nowIso = new Date().toISOString();
          await localSnippetStorage.saveSnippet({
            id: String(statePayload.id || targetId),
            description: String(statePayload.description || rawName),
            public: false,
            comments: 0,
            files: {
              [filename]: {
                filename,
                type: 'text/plain',
                language,
                raw_url: '',
                size: code.length,
                content: code,
              },
            },
            html_url: '',
            created_at: String(statePayload.createdAt || nowIso),
            updated_at: String(statePayload.updatedAt || nowIso),
            owner: { login: 'local', avatar_url: '' },
            storageScope: 'local',
            localUpdatedAt: String(statePayload.updatedAt || nowIso),
          });
          await syncMcpElectronBridgeNow();
        } catch {
          // Best-effort local storage mirror.
        }
        return;
      }

      if (!statePayload) return;
      if (tool === 'gsm_update_repo_curation') {
        const repoId = Number(targetId);
        if (Number.isFinite(repoId)) {
          const existing = useAppStore.getState().repositories.find((r) => r.id === repoId);
          if (existing) {
            updateRepository({
              ...existing,
              ...(statePayload.custom_category === null
                ? { custom_category: undefined }
                : typeof statePayload.custom_category === 'string'
                  ? { custom_category: statePayload.custom_category }
                  : {}),
              ...(Array.isArray(statePayload.custom_tags)
                ? { custom_tags: statePayload.custom_tags.map(String) }
                : statePayload.custom_tags === null
                  ? { custom_tags: [] }
                  : {}),
              ...(statePayload.custom_notes === null
                ? { custom_notes: undefined }
                : typeof statePayload.custom_notes === 'string'
                  ? { custom_notes: statePayload.custom_notes }
                  : {}),
              ...(statePayload.custom_alias === null
                ? { custom_alias: undefined }
                : typeof statePayload.custom_alias === 'string'
                  ? { custom_alias: statePayload.custom_alias }
                  : {}),
              ...(statePayload.adoption_status === null
                ? { adoption_status: undefined }
                : typeof statePayload.adoption_status === 'string'
                  ? {
                      adoption_status:
                        statePayload.adoption_status as typeof existing.adoption_status,
                    }
                  : {}),
              last_edited:
                typeof statePayload.last_edited === 'string'
                  ? statePayload.last_edited
                  : new Date().toISOString(),
            });
          }
        }
      }
    },
    [updateRepository],
  );

  const approvePendingRequest = useCallback(
    async (approvalId: string) => {
      const base = resolveLocalAdminBaseUrl();
      if (!base || !mcpConfig.token) return;
      try {
        const res = await fetch(
          `${base}/mcp/admin/approvals/${encodeURIComponent(approvalId)}/approve`,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${mcpConfig.token}` },
          },
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as {
          appliedRecord?: {
            tool: string;
            targetId: string;
            afterState?: Record<string, unknown> | null;
          };
        };
        if (data.appliedRecord) {
          await mirrorCurationRecordToStore(
            data.appliedRecord.tool,
            data.appliedRecord.targetId,
            data.appliedRecord.afterState,
          );
        }
        await fetchLocalApprovals();
        if (mountedRef.current) {
          toast(t('mcpSettingsPanel.approval-approved-toast'), 'success');
        }
      } catch (reason) {
        if (mountedRef.current) {
          setError(resolveError(reason));
          toast(t('useMcpActions.operation-failed'), 'error');
        }
      }
    },
    [
      fetchLocalApprovals,
      mcpConfig.token,
      mirrorCurationRecordToStore,
      resolveError,
      resolveLocalAdminBaseUrl,
      t,
      toast,
    ],
  );

  const rejectPendingRequest = useCallback(
    async (approvalId: string) => {
      const base = resolveLocalAdminBaseUrl();
      if (!base || !mcpConfig.token) return;
      try {
        const res = await fetch(
          `${base}/mcp/admin/approvals/${encodeURIComponent(approvalId)}/reject`,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${mcpConfig.token}` },
          },
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        await fetchLocalApprovals();
        if (mountedRef.current) {
          toast(t('mcpSettingsPanel.approval-rejected-toast'), 'success');
        }
      } catch (reason) {
        if (mountedRef.current) {
          setError(resolveError(reason));
          toast(t('useMcpActions.operation-failed'), 'error');
        }
      }
    },
    [fetchLocalApprovals, mcpConfig.token, resolveError, resolveLocalAdminBaseUrl, t, toast],
  );

  const undoCurationHistory = useCallback(
    async (historyId: string) => {
      const base = resolveLocalAdminBaseUrl();
      if (!base || !mcpConfig.token) return;
      try {
        const res = await fetch(`${base}/mcp/admin/history/${encodeURIComponent(historyId)}/undo`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${mcpConfig.token}` },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as {
          revertedRecord?: {
            tool: string;
            targetId: string;
            beforeState?: Record<string, unknown> | null;
          };
        };
        if (data.revertedRecord) {
          await mirrorCurationRecordToStore(
            data.revertedRecord.tool,
            data.revertedRecord.targetId,
            data.revertedRecord.beforeState,
          );
        }
        await fetchLocalApprovals();
        if (mountedRef.current) {
          toast(t('mcpSettingsPanel.history-undone-toast'), 'success');
        }
      } catch (reason) {
        if (mountedRef.current) {
          setError(resolveError(reason));
          toast(t('useMcpActions.operation-failed'), 'error');
        }
      }
    },
    [
      fetchLocalApprovals,
      mcpConfig.token,
      mirrorCurationRecordToStore,
      resolveError,
      resolveLocalAdminBaseUrl,
      t,
      toast,
    ],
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
    setBridgeTestResult(null);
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
      setPreviewingClientId(clientId);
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
      } finally {
        if (mountedRef.current) {
          setPreviewingClientId((current) => (current === clientId ? null : current));
        }
      }
    },
    [backendMode, resolveError, t, toast],
  );

  const applyClientInternal = useCallback(
    async (
      clientId: string,
      options?: { silent?: boolean; skipDetect?: boolean },
    ): Promise<{ ok: boolean; error?: string }> => {
      if (backendMode || !isElectron() || !window.electronAPI?.mcp?.applyClientConfig) {
        return { ok: false };
      }
      const silent = Boolean(options?.silent);
      const skipDetect = Boolean(options?.skipDetect);
      setApplyingClientIds((prev) => new Set(prev).add(clientId));
      try {
        const res = await window.electronAPI.mcp.applyClientConfig(clientId);
        if (!mountedRef.current) {
          return { ok: res.ok, error: res.error };
        }
        if (res.ok) {
          if (!silent) {
            toast(t('mcpSettingsPanel.client-config-applied'), 'success');
            setPreviewData(null);
          }
          if (!skipDetect) {
            await detectClients();
          }
          return { ok: true };
        }
        if (!silent) {
          toast(res.error || t('useMcpActions.operation-failed'), 'error');
        }
        return { ok: false, error: res.error };
      } catch (reason) {
        console.error('Failed to apply MCP client config:', reason);
        const resolved = resolveError(reason);
        if (mountedRef.current) {
          setError(resolved);
          if (!silent) {
            toast(t('useMcpActions.operation-failed'), 'error');
          }
        }
        return { ok: false, error: resolved };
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

  const applyClient = useCallback(
    async (clientId: string): Promise<boolean> => {
      const result = await applyClientInternal(clientId);
      return result.ok;
    },
    [applyClientInternal],
  );

  const syncOutdatedClients = useCallback(async () => {
    const outdated = clients.filter((c) => c.status === 'token_outdated');
    if (outdated.length === 0) return;
    if (syncInFlightRef.current) return;
    syncInFlightRef.current = true;
    setLastSyncFailedClients([]);

    let succeededCount = 0;
    const failedNames: string[] = [];

    try {
      for (const client of outdated) {
        if (!mountedRef.current) return;
        const res = await applyClientInternal(client.id, { silent: true, skipDetect: true });
        if (res.ok) {
          succeededCount += 1;
        } else {
          failedNames.push(client.name);
        }
      }

      if (!mountedRef.current) return;
      await detectClients();
      if (!mountedRef.current) return;

      if (failedNames.length === 0) {
        setTokenJustReset(false);
        setLastSyncFailedClients([]);
        toast(t('mcpSettingsPanel.batch-sync-success', { count: succeededCount }), 'success');
      } else {
        setLastSyncFailedClients(failedNames);
        const names = failedNames.join(', ');
        if (succeededCount > 0) {
          toast(
            t('mcpSettingsPanel.batch-sync-partial', {
              succeeded: succeededCount,
              failed: failedNames.length,
              names,
            }),
            'error',
          );
        } else {
          toast(
            t('mcpSettingsPanel.batch-sync-failed', {
              count: failedNames.length,
              names,
            }),
            'error',
          );
        }
      }
    } finally {
      syncInFlightRef.current = false;
    }
  }, [applyClientInternal, clients, detectClients, t, toast]);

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
        const res = await window.electronAPI.mcp.openClientConfigDir(dirPath);
        if (mountedRef.current && res && res.ok === false) {
          if (res.errorCode === 'DIR_NOT_FOUND') {
            toast(t('mcpSettingsPanel.open-config-dir-not-found'), 'error');
          } else {
            toast(res.error || t('mcpSettingsPanel.open-config-dir-failed'), 'error');
          }
        }
      } catch (reason) {
        console.error('Failed to open MCP client config directory:', reason);
        if (mountedRef.current) {
          setError(resolveError(reason));
          toast(t('mcpSettingsPanel.open-config-dir-failed'), 'error');
        }
      }
    },
    [backendMode, resolveError, t, toast],
  );

  const clearPreview = useCallback(() => {
    if (previewData?.clientId && applyingClientIds.has(previewData.clientId)) {
      return;
    }
    setPreviewData(null);
  }, [applyingClientIds, previewData?.clientId]);

  return {
    loading,
    saving,
    error,
    backendMode,
    backendUrl: backend.backendUrl,
    vectorAvailable,
    endpoints,
    runtimeState,
    domains,
    writePolicy,
    supportedWritePolicies,
    pendingApprovals,
    curationHistory,
    clients,
    clientsLoading,
    clientsError,
    bridgeRuntime,
    previewingClientId,
    applyingClientId,
    applyingClientIds,
    testingBridge,
    bridgeTestResult,
    previewData,
    tokenJustReset,
    lastSyncFailedClients,
    clearError: () => setError(null),
    clearPreview,
    invalidateBridgeTestResult,
    refresh: refreshFromBackend,
    toggle,
    retryLocalStart,
    resetToken,
    setRedactSensitive,
    setDomainEnabled,
    setWritePolicy,
    approvePendingRequest,
    rejectPendingRequest,
    undoCurationHistory,
    detectClients,
    scheduleDetectClients,
    previewClient,
    applyClient,
    syncOutdatedClients,
    testBridgeConnection,
    openClientConfigDir,
  };
};

import { useT } from '../../../i18n/useT';
import { useCallback, useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { ProxyConfig, RpcDownloadConfig } from '../../../types';
import { useAppStore } from '../../../store/useAppStore';
import { backend } from '../../../services/backendAdapter';
import { electronProxy, isElectron } from '../../../services/electronProxy';
import { getProfileHeader } from '../../../services/profileStorage';
import { testRpcDownload, type RpcTestResult } from '../../../services/rpcDownloadService';
import {
  formatDesktopDownloadError,
  getDesktopDownloadDir,
  isDesktopDownloadDirSupported,
  resetDesktopDownloadDir,
  selectDesktopDownloadDir,
  type DesktopDownloadDirInfo,
} from '../../../hooks/useReleaseArtifactActions';

type ConnectionResult = { success: boolean; error?: string };
type RpcConnectionResult = RpcTestResult;

function isProxyConfigEqual(a: ProxyConfig, b: ProxyConfig): boolean {
  return (
    Boolean(a.enabled) === Boolean(b.enabled) &&
    (a.type || 'http') === (b.type || 'http') &&
    (a.host ?? '') === (b.host ?? '') &&
    (a.port ?? 0) === (b.port ?? 0) &&
    (a.username || '') === (b.username || '') &&
    (a.password || '') === (b.password || '')
  );
}

function isRpcConfigEqual(a: RpcDownloadConfig, b: RpcDownloadConfig): boolean {
  return (
    Boolean(a.enabled) === Boolean(b.enabled) &&
    (a.host ?? '') === (b.host ?? '') &&
    (a.port ?? 0) === (b.port ?? 0) &&
    (a.secret || '') === (b.secret || '')
  );
}

export type NetworkFormField = 'proxyHost' | 'proxyPort' | 'rpcHost' | 'rpcPort';
export type NetworkFieldErrors = Partial<Record<NetworkFormField, string>>;

export interface NetworkActions {
  canUseProxy: boolean;
  canConfigureDownloadDir: boolean;
  downloadDirInfo: DesktopDownloadDirInfo | null;
  isUpdatingDownloadDir: boolean;
  downloadDirError: string | null;
  form: ProxyConfig;
  rpcForm: RpcDownloadConfig;
  testing: boolean;
  saving: boolean;
  isProxyToggling: boolean;
  testResult: ConnectionResult | null;
  rpcTesting: boolean;
  rpcSaving: boolean;
  isRpcToggling: boolean;
  rpcTestResult: RpcConnectionResult | null;
  hasStoredSecret: boolean;
  isFormValid: boolean;
  isRpcFormValid: boolean;
  hasProxyChanges: boolean;
  hasRpcChanges: boolean;
  setForm: (config: ProxyConfig) => void;
  setRpcForm: (config: RpcDownloadConfig) => void;
  clearStoredSecret: () => void;
  resetDrafts: () => void;
  validateProxy: () => NetworkFieldErrors;
  validateRpc: () => NetworkFieldErrors;
  saveProxy: () => Promise<boolean>;
  testProxy: () => Promise<void>;
  toggleProxy: (enabled: boolean) => Promise<void>;
  saveRpc: () => Promise<boolean>;
  testRpc: () => Promise<void>;
  toggleRpc: (enabled: boolean) => Promise<void>;
  selectDownloadDir: () => Promise<void>;
  resetDownloadDir: () => Promise<void>;
}

/**
 * Owns all service-facing network settings operations. Local persistence remains
 * in the existing store, preserving its intentional proxy-password/RPC-secret
 * asymmetry.
 */
export const useNetworkActions = (): NetworkActions => {
  const t = useT('settings');
  const translateReleaseKey = useCallback(
    (key: string, params?: Record<string, unknown>) => t(`releases:${key}`, params),
    [t],
  );
  const { proxyConfig, setProxyConfig, rpcDownloadConfig, setRpcDownloadConfig, backendApiSecret } =
    useAppStore(
      useShallow((state) => ({
        proxyConfig: state.proxyConfig,
        setProxyConfig: state.setProxyConfig,
        rpcDownloadConfig: state.rpcDownloadConfig,
        setRpcDownloadConfig: state.setRpcDownloadConfig,
        backendApiSecret: state.backendApiSecret,
      })),
    );
  const [form, setForm] = useState<ProxyConfig>(proxyConfig);
  const [rpcForm, setRpcForm] = useState<RpcDownloadConfig>(rpcDownloadConfig);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [isProxyToggling, setIsProxyToggling] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionResult | null>(null);
  const [rpcTesting, setRpcTesting] = useState(false);
  const [rpcSaving, setRpcSaving] = useState(false);
  const [isRpcToggling, setIsRpcToggling] = useState(false);
  const [rpcTestResult, setRpcTestResult] = useState<RpcConnectionResult | null>(null);
  const [hasStoredSecret, setHasStoredSecret] = useState(() => !!rpcDownloadConfig.secret);
  const canConfigureDownloadDir = isDesktopDownloadDirSupported();
  const [downloadDirInfo, setDownloadDirInfo] = useState<DesktopDownloadDirInfo | null>(null);
  const [isUpdatingDownloadDir, setIsUpdatingDownloadDir] = useState(false);
  const [downloadDirError, setDownloadDirError] = useState<string | null>(null);

  useEffect(() => {
    if (!canConfigureDownloadDir) return;
    let cancelled = false;
    void getDesktopDownloadDir()
      .then((info) => {
        if (!cancelled && info) setDownloadDirInfo(info);
      })
      .catch(() => {
        // Ignore bridge errors when loading download directory
      });
    return () => {
      cancelled = true;
    };
  }, [canConfigureDownloadDir]);

  useEffect(() => {
    setForm((current) => ({ ...current, enabled: proxyConfig.enabled }));
  }, [proxyConfig]);
  useEffect(() => {
    setRpcForm((current) => ({ ...current, enabled: rpcDownloadConfig.enabled }));
  }, [rpcDownloadConfig]);

  const getRpcBaseUrl = useCallback(async (): Promise<string> => {
    if (!backend.isAvailable) await backend.init();
    if (!backend.backendUrl) throw new Error('Backend not available');
    return backend.backendUrl;
  }, []);

  useEffect(() => {
    let cancelled = false;
    const loadRpcConfig = async () => {
      try {
        const base = await getRpcBaseUrl();
        if (cancelled) return;
        const headers: Record<string, string> = {
          ...(backendApiSecret ? { Authorization: `Bearer ${backendApiSecret}` } : {}),
          ...getProfileHeader(),
        };
        const response = await fetch(`${base}/settings/rpc-download`, { headers });
        if (!response.ok || cancelled) return;
        const data = (await response.json()) as Partial<RpcDownloadConfig> & {
          hasSecret?: boolean;
        };
        if (cancelled) return;
        if (data.hasSecret) setHasStoredSecret(true);
        if (data.enabled !== undefined || data.host || data.port) {
          const currentStoreConfig = useAppStore.getState().rpcDownloadConfig;
          const hydratedConfig = {
            ...currentStoreConfig,
            enabled: data.enabled ?? currentStoreConfig.enabled,
            host: data.host || currentStoreConfig.host,
            port: data.port || currentStoreConfig.port,
          };
          if (!isRpcConfigEqual(hydratedConfig, currentStoreConfig)) {
            setRpcForm((current) =>
              isRpcConfigEqual(current, currentStoreConfig) ? hydratedConfig : current,
            );
            setRpcDownloadConfig(hydratedConfig);
          }
        }
      } catch {
        // Backend RPC state is optional and should never prevent settings use.
      }
    };
    void loadRpcConfig();
    return () => {
      cancelled = true;
    };
  }, [backendApiSecret, getRpcBaseUrl, setRpcDownloadConfig]);

  const backendHeaders = useCallback(
    (): Record<string, string> => ({
      'Content-Type': 'application/json',
      ...(backendApiSecret ? { Authorization: `Bearer ${backendApiSecret}` } : {}),
      ...getProfileHeader(),
    }),
    [backendApiSecret],
  );

  const putProxy = useCallback(
    async (config: ProxyConfig) => {
      if (isElectron()) await electronProxy.setProxy(config);
      if (backend.isAvailable) {
        const response = await fetch('/api/settings/proxy', {
          method: 'PUT',
          headers: backendHeaders(),
          body: JSON.stringify(config),
        });
        if (!response.ok) throw new Error(`Backend returned ${response.status}`);
      }
    },
    [backendHeaders],
  );

  const isFormValid =
    !form.enabled ||
    Boolean(
      form.host.trim() && Number.isInteger(form.port) && form.port >= 1 && form.port <= 65535,
    );
  const isRpcFormValid =
    !rpcForm.enabled ||
    Boolean(
      rpcForm.host.trim() &&
      Number.isInteger(rpcForm.port) &&
      rpcForm.port >= 1 &&
      rpcForm.port <= 65535,
    );

  const validateProxy = useCallback((): NetworkFieldErrors => {
    if (!form.enabled) return {};
    const errors: NetworkFieldErrors = {};
    if (!form.host.trim()) {
      errors.proxyHost = t('useNetworkActions.host-is-required');
    }
    if (!Number.isInteger(form.port) || form.port < 1 || form.port > 65535) {
      errors.proxyPort = t('useNetworkActions.port-must-be-between-1-and-65535');
    }
    return errors;
  }, [form.enabled, form.host, form.port, t]);

  const validateRpc = useCallback((): NetworkFieldErrors => {
    if (!rpcForm.enabled) return {};
    const errors: NetworkFieldErrors = {};
    if (!rpcForm.host.trim()) {
      errors.rpcHost = t('useNetworkActions.host-is-required');
    }
    if (!Number.isInteger(rpcForm.port) || rpcForm.port < 1 || rpcForm.port > 65535) {
      errors.rpcPort = t('useNetworkActions.port-must-be-between-1-and-65535');
    }
    return errors;
  }, [rpcForm.enabled, rpcForm.host, rpcForm.port, t]);

  const saveProxy = useCallback(async (): Promise<boolean> => {
    if (!isFormValid) return false;
    setSaving(true);
    setTestResult(null);
    const previous = proxyConfig;
    try {
      await putProxy(form);
      // Store persists the complete proxy configuration, including authentication credentials.
      setProxyConfig(form);
      return true;
    } catch (reason) {
      if (isElectron()) {
        try {
          await electronProxy.setProxy(previous);
        } catch {
          /* best-effort rollback */
        }
      }
      setTestResult({
        success: false,
        error: reason instanceof Error ? reason.message : t('useNetworkActions.save-failed'),
      });
      return false;
    } finally {
      setSaving(false);
    }
  }, [form, isFormValid, proxyConfig, putProxy, setProxyConfig, t]);

  const testProxy = useCallback(async () => {
    setTesting(true);
    setTestResult(null);
    try {
      if (isElectron()) {
        setTestResult(await electronProxy.testProxy(form));
      } else if (backend.isAvailable) {
        const response = await fetch('/api/settings/proxy/test', {
          method: 'POST',
          headers: backendHeaders(),
          body: JSON.stringify(form),
        });
        setTestResult((await response.json()) as ConnectionResult);
      }
    } catch (reason) {
      setTestResult({
        success: false,
        error: reason instanceof Error ? reason.message : 'Unknown error',
      });
    } finally {
      setTesting(false);
    }
  }, [backendHeaders, form]);

  const toggleProxy = useCallback(
    async (enabled: boolean) => {
      if (isProxyToggling) return;
      const previousForm = form;
      const previousConfig = proxyConfig;
      const nextConfig = { ...proxyConfig, enabled };
      setIsProxyToggling(true);
      setForm((current) => ({ ...current, enabled }));
      setTestResult(null);
      try {
        await putProxy(nextConfig);
        setProxyConfig(nextConfig);
      } catch (reason) {
        if (isElectron()) {
          try {
            await electronProxy.setProxy(previousConfig);
          } catch {
            /* best-effort rollback */
          }
        }
        setForm(previousForm);
        setTestResult({
          success: false,
          error: reason instanceof Error ? reason.message : t('useNetworkActions.save-failed'),
        });
      } finally {
        setIsProxyToggling(false);
      }
    },
    [form, isProxyToggling, proxyConfig, putProxy, setProxyConfig, t],
  );

  const putRpc = useCallback(
    async (config: RpcDownloadConfig) => {
      if (!backend.isAvailable) return;
      const base = await getRpcBaseUrl();
      const body: Record<string, unknown> = {
        enabled: config.enabled,
        host: config.host,
        port: config.port,
      };
      // Empty field means retain existing backend secret; non-empty updates it.
      if (config.secret) body.secret = config.secret;
      const response = await fetch(`${base}/settings/rpc-download`, {
        method: 'PUT',
        headers: backendHeaders(),
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`Backend returned ${response.status}`);
    },
    [backendHeaders, getRpcBaseUrl],
  );

  const saveRpc = useCallback(async (): Promise<boolean> => {
    if (!isRpcFormValid) return false;
    setRpcSaving(true);
    setRpcTestResult(null);
    try {
      await putRpc(rpcForm);
      // Unlike proxy passwords, secret is intentionally retained by store partialize.
      setRpcDownloadConfig(rpcForm);
      if (rpcForm.secret) setHasStoredSecret(true);
      return true;
    } catch (reason) {
      setRpcTestResult({
        success: false,
        error: reason instanceof Error ? reason.message : t('useNetworkActions.save-failed'),
      });
      return false;
    } finally {
      setRpcSaving(false);
    }
  }, [isRpcFormValid, putRpc, rpcForm, setRpcDownloadConfig, t]);

  const testRpc = useCallback(async () => {
    setRpcTesting(true);
    setRpcTestResult(null);
    try {
      setRpcTestResult(await testRpcDownload(rpcForm, backendApiSecret || undefined));
    } catch (reason) {
      setRpcTestResult({
        success: false,
        errorCode: 'unknown',
        errorDetail: reason instanceof Error ? reason.message : undefined,
      });
    } finally {
      setRpcTesting(false);
    }
  }, [backendApiSecret, rpcForm]);

  const toggleRpc = useCallback(
    async (enabled: boolean) => {
      if (isRpcToggling) return;
      const previous = rpcForm;
      const nextConfig = { ...rpcDownloadConfig, enabled };
      setIsRpcToggling(true);
      setRpcForm((current) => ({ ...current, enabled }));
      setRpcTestResult(null);
      try {
        await putRpc(nextConfig);
        setRpcDownloadConfig(nextConfig);
      } catch (reason) {
        setRpcForm(previous);
        setRpcTestResult({
          success: false,
          error: reason instanceof Error ? reason.message : t('useNetworkActions.save-failed'),
        });
      } finally {
        setIsRpcToggling(false);
      }
    },
    [isRpcToggling, putRpc, rpcDownloadConfig, rpcForm, setRpcDownloadConfig, t],
  );

  const resetDrafts = useCallback(() => {
    setForm(proxyConfig);
    setRpcForm(rpcDownloadConfig);
  }, [proxyConfig, rpcDownloadConfig]);

  const selectDownloadDir = useCallback(async () => {
    if (!canConfigureDownloadDir || isUpdatingDownloadDir) return;
    setIsUpdatingDownloadDir(true);
    setDownloadDirError(null);
    try {
      const result = await selectDesktopDownloadDir();
      if (!result) return;
      if (!result.canceled) {
        if (result.success) {
          setDownloadDirInfo({
            downloadDir: result.downloadDir,
            defaultDir: result.defaultDir,
            isCustom: result.isCustom,
          });
        } else {
          const errorCode = result.errorCode ?? result.code;
          setDownloadDirError(
            errorCode
              ? formatDesktopDownloadError(
                  errorCode,
                  result.errorMeta,
                  result.error,
                  translateReleaseKey,
                )
              : result.error || t('useNetworkActions.save-failed'),
          );
        }
      }
    } catch (reason) {
      setDownloadDirError(
        reason instanceof Error ? reason.message : t('useNetworkActions.save-failed'),
      );
    } finally {
      setIsUpdatingDownloadDir(false);
    }
  }, [canConfigureDownloadDir, isUpdatingDownloadDir, t, translateReleaseKey]);

  const resetDownloadDir = useCallback(async () => {
    if (!canConfigureDownloadDir || isUpdatingDownloadDir) return;
    setIsUpdatingDownloadDir(true);
    setDownloadDirError(null);
    try {
      const result = await resetDesktopDownloadDir();
      if (!result) return;
      if (result.success) {
        setDownloadDirInfo({
          downloadDir: result.downloadDir,
          defaultDir: result.defaultDir,
          isCustom: result.isCustom,
        });
      } else {
        const errorCode = result.errorCode ?? result.code;
        setDownloadDirError(
          errorCode
            ? formatDesktopDownloadError(
                errorCode,
                result.errorMeta,
                result.error,
                translateReleaseKey,
              )
            : result.error || t('useNetworkActions.save-failed'),
        );
      }
    } catch (reason) {
      setDownloadDirError(
        reason instanceof Error ? reason.message : t('useNetworkActions.save-failed'),
      );
    } finally {
      setIsUpdatingDownloadDir(false);
    }
  }, [canConfigureDownloadDir, isUpdatingDownloadDir, t, translateReleaseKey]);

  return {
    canUseProxy: isElectron() || backend.isAvailable,
    canConfigureDownloadDir,
    downloadDirInfo,
    isUpdatingDownloadDir,
    downloadDirError,
    form,
    rpcForm,
    testing,
    saving,
    isProxyToggling,
    testResult,
    rpcTesting,
    rpcSaving,
    isRpcToggling,
    rpcTestResult,
    hasStoredSecret,
    isFormValid,
    isRpcFormValid,
    hasProxyChanges: !isProxyConfigEqual(form, proxyConfig),
    hasRpcChanges: !isRpcConfigEqual(rpcForm, rpcDownloadConfig),
    setForm,
    setRpcForm,
    clearStoredSecret: () => setHasStoredSecret(false),
    resetDrafts,
    validateProxy,
    validateRpc,
    saveProxy,
    testProxy,
    toggleProxy,
    saveRpc,
    testRpc,
    toggleRpc,
    selectDownloadDir,
    resetDownloadDir,
  };
};

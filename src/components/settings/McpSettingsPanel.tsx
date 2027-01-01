import { TranslateFn } from '../../i18n/useT';
import { Input } from '../ui/input';
import { PasswordInput } from '../ui/password-input';
import { Button } from '../ui/button';
import { Switch } from '../ui/switch';
import { Badge } from '../ui/badge';
import { NumberInput } from '../ui/NumberInput';
import { Modal } from '../Modal';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Cable,
  CircleCheckBig,
  Copy,
  FolderOpen,
  LoaderCircle,
  RefreshCw,
  CircleAlert,
  ShieldCheck,
  Wand2,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { useShallow } from 'zustand/react/shallow';
import { isElectron } from '../../services/electronProxy';
import { useDialog } from '../../hooks/useDialog';
import { resolveMcpBaseUrl, useMcpActions } from '../../features/settings/hooks/useMcpActions';
import { MCP_DEFAULT_HOST, MCP_DEFAULT_PORT, normalizeMcpHost } from '../../utils/mcpHost';
import type { ElectronMcpOutdatedReason } from '../../types/electron-desktop-extensions';
import {
  SettingsCard,
  SettingsDisclosure,
  SettingsDivider,
  SettingsNotice,
  SettingsPageStack,
  SettingsRow,
  SettingsSection,
} from './SettingsPrimitives';

interface McpSettingsPanelProps {
  t: TranslateFn;
}

export const McpSettingsPanel: React.FC<McpSettingsPanelProps> = ({ t }) => {
  const { mcpConfig, setMcpConfig } = useAppStore(
    useShallow((state) => ({
      mcpConfig: state.mcpConfig,
      setMcpConfig: state.setMcpConfig,
      language: state.language,
    })),
  );
  const { toast } = useDialog();
  const {
    loading,
    saving,
    error,
    backendMode,
    backendUrl: activeBackendUrl,
    vectorAvailable,
    endpoints,
    runtimeState,
    clients = [],
    clientsLoading = false,
    clientsError = null,
    bridgeRuntime = null,
    previewingClientId = null,
    applyingClientId = null,
    applyingClientIds,
    testingBridge = false,
    bridgeTestResult = null,
    previewData = null,
    tokenJustReset = false,
    lastSyncFailedClients = [],
    clearPreview,
    refresh: refreshFromBackend,
    toggle: handleToggle,
    retryLocalStart: handleRetryStart,
    resetToken: handleResetToken,
    setRedactSensitive: handleRedactSensitive,
    detectClients: handleDetectClients,
    scheduleDetectClients: handleScheduleDetectClients,
    previewClient: handlePreviewClient,
    applyClient: handleApplyClient,
    syncOutdatedClients: handleSyncOutdatedClients,
    testBridgeConnection: handleTestBridgeConnection,
    openClientConfigDir: handleOpenClientConfigDir,
  } = useMcpActions();
  const [showToken, setShowToken] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [hostInput, setHostInput] = useState(mcpConfig.host || MCP_DEFAULT_HOST);
  const [portInput, setPortInput] = useState(String(mcpConfig.port || MCP_DEFAULT_PORT));

  useEffect(
    () => () => {
      if (copiedTimerRef.current) {
        clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    },
    [],
  );

  const isElectronApp = isElectron();
  const isLocalElectronMode = isElectronApp && !backendMode;

  useEffect(() => {
    setHostInput(mcpConfig.host || MCP_DEFAULT_HOST);
  }, [mcpConfig.host]);

  useEffect(() => {
    setPortInput(String(mcpConfig.port || MCP_DEFAULT_PORT));
  }, [mcpConfig.port]);

  const commitHostInput = useCallback(() => {
    const normalized = normalizeMcpHost(hostInput);
    setHostInput(normalized);
    if (normalized !== mcpConfig.host) {
      setMcpConfig({ host: normalized });
      handleScheduleDetectClients?.();
    }
  }, [handleScheduleDetectClients, hostInput, mcpConfig.host, setMcpConfig]);

  const isAnyApplying = (applyingClientIds?.size ?? 0) > 0 || applyingClientId !== null;
  const isClientApplying = useCallback(
    (clientId: string) =>
      Boolean(applyingClientIds?.has(clientId) || applyingClientId === clientId),
    [applyingClientId, applyingClientIds],
  );

  const formatOutdatedReasons = useCallback(
    (reasons?: ElectronMcpOutdatedReason[]): string => {
      if (!reasons || reasons.length === 0) return '';
      const unique = Array.from(new Set(reasons));
      return unique
        .map((reason) => {
          switch (reason) {
            case 'token':
              return t('settings:mcpSettingsPanel.outdated-reason-token');
            case 'url':
              return t('settings:mcpSettingsPanel.outdated-reason-url');
            case 'bridge_path':
              return t('settings:mcpSettingsPanel.outdated-reason-bridge_path');
            case 'redact_sensitive':
              return t('settings:mcpSettingsPanel.outdated-reason-redact_sensitive');
            case 'runtime_command':
              return t('settings:mcpSettingsPanel.outdated-reason-runtime_command');
          }
        })
        .join(', ');
    },
    [t],
  );

  const outdatedClients = useMemo(
    () => clients.filter((c) => c.status === 'token_outdated'),
    [clients],
  );
  const outdatedSummaryReasons = useMemo(() => {
    const allReasons: ElectronMcpOutdatedReason[] = [];
    for (const client of outdatedClients) {
      if (client.outdatedReasons) {
        allReasons.push(...client.outdatedReasons);
      }
    }
    return formatOutdatedReasons(allReasons);
  }, [formatOutdatedReasons, outdatedClients]);

  const locationOrigin = typeof window !== 'undefined' ? window.location.origin : '';

  const baseUrl = useMemo(
    () =>
      resolveMcpBaseUrl({
        isElectronApp,
        backendMode,
        backendUrl: activeBackendUrl,
        host: mcpConfig.host,
        port: mcpConfig.port || MCP_DEFAULT_PORT,
        runtimeUrl: isLocalElectronMode ? runtimeState.url : null,
        locationOrigin,
      }),
    [
      activeBackendUrl,
      backendMode,
      isElectronApp,
      isLocalElectronMode,
      locationOrigin,
      mcpConfig.host,
      mcpConfig.port,
      runtimeState.url,
    ],
  );

  const hasValidUrl = baseUrl !== null;
  const mcpHttpUrl = hasValidUrl ? `${baseUrl}${endpoints.streamableHttp}` : null;
  const mcpSseUrl = hasValidUrl ? `${baseUrl}${endpoints.sse}` : null;

  const isServiceRunning = backendMode
    ? mcpConfig.enabled
    : isLocalElectronMode
      ? runtimeState.status === 'running'
      : false;
  const isServiceStarting = isLocalElectronMode && runtimeState.status === 'starting';
  const isLocalStartError = isLocalElectronMode && runtimeState.status === 'error';
  const hasToken = Boolean(mcpConfig.token && mcpConfig.token.trim());
  const canCopyConfig = isServiceRunning && hasValidUrl && hasToken;

  const displayedError = error || (isLocalStartError ? runtimeState.error : null);

  const readinessHint = useMemo(() => {
    if (canCopyConfig) return null;
    if (!hasValidUrl) return t('settings:mcpSettingsPanel.ready-hint-invalid-url');
    if (isLocalStartError) return t('settings:mcpSettingsPanel.ready-hint-start-failed');
    if (!isServiceRunning) return t('settings:mcpSettingsPanel.ready-hint-not-running');
    if (!hasToken) return t('settings:mcpSettingsPanel.ready-hint-no-token');
    return null;
  }, [canCopyConfig, hasToken, hasValidUrl, isLocalStartError, isServiceRunning, t]);

  // Streamable HTTP is primary. Legacy SSE config is shown separately for clients that still need it.
  const agentConfigJson = useMemo(() => {
    const config = {
      mcpServers: {
        'github-stars-manager': {
          url: mcpHttpUrl ?? '<unavailable>',
          headers: {
            Authorization: `Bearer ${mcpConfig.token || '<token>'}`,
          },
        },
      },
    };
    return JSON.stringify(config, null, 2);
  }, [mcpHttpUrl, mcpConfig.token]);

  const agentSseConfigJson = useMemo(() => {
    const config = {
      mcpServers: {
        'github-stars-manager': {
          // Some older MCP clients expect the SSE GET URL (not Streamable HTTP)
          url: mcpSseUrl ?? '<unavailable>',
          headers: {
            Authorization: `Bearer ${mcpConfig.token || '<token>'}`,
          },
        },
      },
    };
    return JSON.stringify(config, null, 2);
  }, [mcpSseUrl, mcpConfig.token]);

  const maskToken = useCallback(
    (json: string) =>
      showToken || !mcpConfig.token ? json : json.split(mcpConfig.token).join('••••••••'),
    [mcpConfig.token, showToken],
  );

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      toast(t('mcpSettingsPanel.copied'), 'success');
      if (copiedTimerRef.current) {
        clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = setTimeout(() => {
        copiedTimerRef.current = null;
        setCopiedKey(null);
      }, 1500);
    } catch {
      toast(t('mcpSettingsPanel.copy-failed'), 'error');
    }
  };

  const statusLabel = isServiceStarting
    ? t('settings:mcpSettingsPanel.starting')
    : isLocalStartError
      ? t('settings:mcpSettingsPanel.start-failed')
      : isServiceRunning
        ? t('mcpSettingsPanel.running')
        : t('mcpSettingsPanel.stopped');

  return (
    <SettingsPageStack>
      <p className="text-label text-secondary">
        {t('mcpSettingsPanel.let-agents-claude-code-cursor-etc-read-your-star')}
      </p>

      {displayedError && (
        <SettingsNotice tone="destructive" icon={<CircleAlert />}>
          {displayedError}
        </SettingsNotice>
      )}

      <SettingsSection title={t('mcpSettingsPanel.mcp-server')}>
        <SettingsCard>
          <SettingsRow
            icon={<Cable />}
            title={t('mcpSettingsPanel.enable-mcp-server')}
            description={
              backendMode
                ? t('mcpSettingsPanel.backend-mode-mounted-at-mcp')
                : isElectronApp
                  ? t('mcpSettingsPanel.desktop-local-mode-127-0-0-1')
                  : t('mcpSettingsPanel.requires-backend-connection')
            }
          >
            <Switch
              checked={mcpConfig.enabled}
              disabled={saving || loading}
              onCheckedChange={(checked) => void handleToggle(checked)}
              aria-label={t('mcpSettingsPanel.enable-mcp-service')}
            />
          </SettingsRow>
          <SettingsDivider />
          <SettingsRow
            icon={
              loading || isServiceStarting ? (
                <LoaderCircle className="animate-spin text-tertiary" />
              ) : isLocalStartError ? (
                <CircleAlert className="text-destructive" />
              ) : isServiceRunning ? (
                <CircleCheckBig className="text-status-green" />
              ) : (
                <CircleAlert className="text-tertiary" />
              )
            }
            title={t('mcpSettingsPanel.status-with-value', { status: statusLabel })}
          >
            {isLocalStartError && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={saving}
                onClick={() => void handleRetryStart()}
              >
                {t('settings:mcpSettingsPanel.retry-start')}
              </Button>
            )}
            {backendMode && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => void refreshFromBackend()}
                aria-label={t('mcpSettingsPanel.refresh')}
              >
                <RefreshCw className="size-4 text-secondary" />
              </Button>
            )}
          </SettingsRow>
          <SettingsDivider />
          <SettingsRow
            icon={<ShieldCheck />}
            title={t('settings:mcpSettingsPanel.redact-sensitive-title')}
            description={t('settings:mcpSettingsPanel.redact-sensitive-desc')}
          >
            <Switch
              checked={mcpConfig.redactSensitive !== false}
              disabled={saving || loading}
              onCheckedChange={(checked) => void handleRedactSensitive?.(checked)}
              aria-label={t('settings:mcpSettingsPanel.redact-sensitive-title')}
            />
          </SettingsRow>
        </SettingsCard>

        {vectorAvailable === false && (
          <SettingsNotice tone="warning" live={false} icon={<CircleAlert />}>
            {t('mcpSettingsPanel.vector-search-not-configured-gsm-vector-search-w')}
          </SettingsNotice>
        )}
        {vectorAvailable === true && (
          <SettingsNotice tone="success" live={false} icon={<CircleCheckBig />}>
            {t('mcpSettingsPanel.vector-search-enabled-gsm-vector-search-is-liste')}
          </SettingsNotice>
        )}
      </SettingsSection>

      {isLocalElectronMode && (
        <SettingsSection
          title={t('mcpSettingsPanel.local-listen')}
          description={t('mcpSettingsPanel.binds-to-127-0-0-1-by-default-local-agents-only')}
        >
          <SettingsCard className="px-3.5 py-3.5">
            <div className="grid max-w-md grid-cols-2 gap-3">
              <label className="block text-label font-medium text-foreground">
                {t('mcpSettingsPanel.host')}
                <Input
                  type="text"
                  value={hostInput}
                  onChange={(e) => setHostInput(e.target.value)}
                  onBlur={commitHostInput}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitHostInput();
                    }
                  }}
                  className="mt-1.5"
                />
              </label>
              <label className="block text-label font-medium text-foreground">
                {t('mcpSettingsPanel.port')}
                <NumberInput
                  min={1}
                  max={65535}
                  draftValue={portInput}
                  onDraftChange={(value) => {
                    setPortInput(value);
                  }}
                  onDraftCommit={(parsed) => {
                    const port = parsed ?? MCP_DEFAULT_PORT;
                    setPortInput(String(port));
                    if (port !== mcpConfig.port) {
                      setMcpConfig({ port });
                      handleScheduleDetectClients?.();
                    }
                  }}
                  className="mt-1.5 w-full"
                />
              </label>
            </div>
            <p className="mt-2.5 text-caption text-tertiary">
              {t('settings:mcpSettingsPanel.local-listen-auto-redetect-hint')}
            </p>
          </SettingsCard>
        </SettingsSection>
      )}

      {isLocalElectronMode && (
        <SettingsSection
          title={t('settings:mcpSettingsPanel.client-wizard-title')}
          description={t('settings:mcpSettingsPanel.client-wizard-desc')}
          actions={
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!canCopyConfig || testingBridge}
                onClick={() => void handleTestBridgeConnection?.()}
                data-testid="mcp-bridge-self-test-btn"
              >
                {testingBridge ? (
                  <LoaderCircle className="size-3.5 animate-spin" />
                ) : (
                  <Activity className="size-3.5" />
                )}
                <span>{t('settings:mcpSettingsPanel.bridge-self-test')}</span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={clientsLoading}
                onClick={() => void handleDetectClients?.()}
              >
                <RefreshCw className={`size-3.5 ${clientsLoading ? 'animate-spin' : ''}`} />
                <span>{t('settings:mcpSettingsPanel.redetect-clients')}</span>
              </Button>
            </div>
          }
        >
          {!canCopyConfig && readinessHint && (
            <SettingsNotice
              tone="warning"
              live={false}
              icon={<CircleAlert />}
              data-testid="mcp-wizard-readiness-notice"
              action={
                !mcpConfig.enabled && !isLocalStartError ? (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    disabled={saving || loading}
                    onClick={() => void handleToggle(true)}
                  >
                    {t('settings:mcpSettingsPanel.enable-mcp-service-action')}
                  </Button>
                ) : undefined
              }
            >
              {readinessHint}
            </SettingsNotice>
          )}

          {canCopyConfig && bridgeRuntime && !bridgeRuntime.available && (
            <SettingsNotice
              tone="destructive"
              live={false}
              icon={<CircleAlert />}
              action={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={clientsLoading}
                  onClick={() => void handleDetectClients?.()}
                >
                  <RefreshCw className="size-3.5" />
                  <span>{t('settings:mcpSettingsPanel.redetect-clients')}</span>
                </Button>
              }
            >
              {t('settings:mcpSettingsPanel.bridge-runtime-missing')}
            </SettingsNotice>
          )}

          {canCopyConfig && bridgeRuntime?.available && !bridgeTestResult && (
            <SettingsNotice tone="neutral" live={false} icon={<Activity />}>
              {t('settings:mcpSettingsPanel.bridge-runtime-ready', {
                command: bridgeRuntime.command,
              })}
            </SettingsNotice>
          )}

          {bridgeTestResult && (
            <SettingsNotice
              tone={bridgeTestResult.ok ? 'success' : 'destructive'}
              icon={bridgeTestResult.ok ? <CircleCheckBig /> : <CircleAlert />}
            >
              {bridgeTestResult.ok
                ? bridgeTestResult.runtimeCommand || bridgeRuntime?.command
                  ? t('settings:mcpSettingsPanel.bridge-test-success-with-runtime', {
                      command: bridgeTestResult.runtimeCommand || bridgeRuntime?.command || '',
                      toolCount: bridgeTestResult.toolCount ?? 0,
                      latencyMs: bridgeTestResult.latencyMs ?? 0,
                    })
                  : t('settings:mcpSettingsPanel.bridge-test-success', {
                      toolCount: bridgeTestResult.toolCount ?? 0,
                      latencyMs: bridgeTestResult.latencyMs ?? 0,
                    })
                : bridgeTestResult.error || t('settings:mcpSettingsPanel.bridge-test-failed')}
            </SettingsNotice>
          )}

          {outdatedClients.length > 0 && (
            <SettingsNotice
              tone="warning"
              icon={<CircleAlert />}
              action={
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={!canCopyConfig || isAnyApplying}
                  onClick={() => void handleSyncOutdatedClients?.()}
                  data-testid="mcp-sync-all-outdated-btn"
                >
                  <RefreshCw className={`size-3.5 ${isAnyApplying ? 'animate-spin' : ''}`} />
                  <span>{t('settings:mcpSettingsPanel.sync-all-outdated')}</span>
                </Button>
              }
            >
              <div className="space-y-1">
                <p>
                  {tokenJustReset
                    ? t('settings:mcpSettingsPanel.token-reset-sync-prompt')
                    : outdatedSummaryReasons
                      ? t('settings:mcpSettingsPanel.outdated-clients-detected-with-reasons', {
                          count: outdatedClients.length,
                          reasons: outdatedSummaryReasons,
                        })
                      : t('settings:mcpSettingsPanel.outdated-clients-detected', {
                          count: outdatedClients.length,
                        })}
                </p>
                {lastSyncFailedClients.length > 0 && (
                  <p className="text-caption text-destructive">
                    {t('settings:mcpSettingsPanel.batch-sync-failed-banner', {
                      names: lastSyncFailedClients.join(', '),
                    })}
                  </p>
                )}
              </div>
            </SettingsNotice>
          )}

          {clientsError && (
            <SettingsNotice
              tone="destructive"
              icon={<CircleAlert />}
              action={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={clientsLoading}
                  onClick={() => void handleDetectClients?.()}
                >
                  <RefreshCw className={`size-3.5 ${clientsLoading ? 'animate-spin' : ''}`} />
                  <span>{t('settings:mcpSettingsPanel.redetect-clients')}</span>
                </Button>
              }
            >
              <span data-testid="mcp-clients-error">{clientsError}</span>
            </SettingsNotice>
          )}

          {clientsLoading && clients.length === 0 ? (
            <div
              className="grid grid-cols-1 gap-2.5 md:grid-cols-2"
              data-testid="mcp-clients-skeleton"
              aria-busy="true"
            >
              {[0, 1, 2, 3].map((idx) => (
                <SettingsCard key={idx} className="flex flex-col justify-between gap-3 px-3.5 py-3">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="h-4 w-28 animate-pulse rounded bg-fill-hover" />
                      <div className="h-5 w-16 animate-pulse rounded-full bg-fill-hover" />
                    </div>
                    <div className="h-3.5 w-full animate-pulse rounded bg-fill-hover" />
                  </div>
                  <div className="flex justify-end gap-1.5">
                    <div className="h-7 w-7 animate-pulse rounded bg-fill-hover" />
                    <div className="h-7 w-20 animate-pulse rounded bg-fill-hover" />
                  </div>
                </SettingsCard>
              ))}
            </div>
          ) : !clientsError && clients.length === 0 ? (
            <SettingsCard
              className="flex items-center justify-between gap-4 px-4 py-4"
              data-testid="mcp-clients-empty"
            >
              <div className="min-w-0 space-y-0.5">
                <p className="text-label font-medium text-foreground">
                  {t('settings:mcpSettingsPanel.clients-empty-title')}
                </p>
                <p className="text-label-sm text-secondary">
                  {t('settings:mcpSettingsPanel.clients-empty-desc')}
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={clientsLoading}
                onClick={() => void handleDetectClients?.()}
              >
                <RefreshCw className="size-3.5" />
                <span>{t('settings:mcpSettingsPanel.redetect-clients')}</span>
              </Button>
            </SettingsCard>
          ) : clients.length > 0 ? (
            <div
              className="grid grid-cols-1 gap-2.5 md:grid-cols-2"
              data-testid="mcp-client-wizard-grid"
            >
              {clients.map((client) => {
                const statusBadge =
                  client.status === 'configured' ? (
                    <Badge variant="success" className="text-caption">
                      {t('settings:mcpSettingsPanel.client-status-configured')}
                    </Badge>
                  ) : client.status === 'token_outdated' ? (
                    <Badge
                      variant="secondary"
                      className="bg-warning-tint text-caption text-warning"
                    >
                      {t('settings:mcpSettingsPanel.client-status-outdated')}
                    </Badge>
                  ) : client.status === 'not_configured' ? (
                    <Badge variant="secondary" className="text-caption">
                      {t('settings:mcpSettingsPanel.client-status-not-configured')}
                    </Badge>
                  ) : (
                    <Badge variant="outline" className="text-caption text-tertiary">
                      {t('settings:mcpSettingsPanel.client-status-not-installed')}
                    </Badge>
                  );

                const clientReasonsText =
                  client.status === 'token_outdated'
                    ? formatOutdatedReasons(client.outdatedReasons)
                    : '';
                const clientBusy = isClientApplying(client.id) || previewingClientId === client.id;
                const actionVariant = client.status === 'not_installed' ? 'ghost' : 'outline';

                return (
                  <SettingsCard
                    key={client.id}
                    className="flex flex-col justify-between gap-2.5 px-3.5 py-3"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-label font-semibold text-foreground">
                          {client.name}
                        </span>
                        {statusBadge}
                      </div>
                      <p
                        className="truncate font-mono text-caption text-tertiary"
                        title={client.configPath}
                      >
                        {client.configPath}
                      </p>
                      {clientReasonsText && (
                        <p className="text-caption text-warning">
                          {t('settings:mcpSettingsPanel.outdated-reasons-label', {
                            reasons: clientReasonsText,
                          })}
                        </p>
                      )}
                      {client.configError && (
                        <p className="text-caption text-destructive">
                          {t('settings:mcpSettingsPanel.client-json-invalid')}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <Button
                          type="button"
                          variant="ghost"
                          size={client.configError ? 'sm' : 'icon-sm'}
                          disabled={client.configDirExists === false}
                          onClick={() => void handleOpenClientConfigDir?.(client.configDir)}
                          title={
                            client.configDirExists === false
                              ? t('settings:mcpSettingsPanel.config-dir-not-created')
                              : t('settings:mcpSettingsPanel.open-config-dir')
                          }
                          aria-label={t('settings:mcpSettingsPanel.open-config-dir-for-client', {
                            client: client.name,
                          })}
                        >
                          <FolderOpen className="size-3.5" />
                          {client.configError && (
                            <span>{t('settings:mcpSettingsPanel.open-config-dir')}</span>
                          )}
                        </Button>
                        {client.configDirExists === false && (
                          <span className="truncate text-caption text-tertiary">
                            {t('settings:mcpSettingsPanel.config-dir-not-created')}
                          </span>
                        )}
                      </div>
                      {!client.configError && (
                        <Button
                          type="button"
                          variant={actionVariant}
                          size="sm"
                          disabled={!canCopyConfig || clientBusy}
                          onClick={() => void handlePreviewClient?.(client.id)}
                        >
                          {clientBusy ? (
                            <LoaderCircle className="size-3.5 animate-spin" />
                          ) : (
                            <Wand2 className="size-3.5" />
                          )}
                          <span>
                            {client.status === 'configured' || client.status === 'token_outdated'
                              ? t('settings:mcpSettingsPanel.update-client-config')
                              : t('settings:mcpSettingsPanel.one-click-setup')}
                          </span>
                        </Button>
                      )}
                    </div>
                  </SettingsCard>
                );
              })}
            </div>
          ) : null}
        </SettingsSection>
      )}

      <SettingsSection
        title={t('mcpSettingsPanel.access-token')}
        description={t('mcpSettingsPanel.token-is-stored-permanently-and-stays-the-same-a')}
        actions={
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleResetToken()}
            disabled={saving || !mcpConfig.enabled}
            title={!mcpConfig.enabled ? t('mcpSettingsPanel.enable-mcp-first') : undefined}
          >
            {t('mcpSettingsPanel.reset-token')}
          </Button>
        }
      >
        <SettingsCard className="px-3.5 py-3">
          <div className="flex items-center gap-2">
            <PasswordInput
              aria-label={t('mcpSettingsPanel.access-token')}
              readOnly
              visible={showToken}
              onVisibleChange={setShowToken}
              value={mcpConfig.token || ''}
              placeholder={t('mcpSettingsPanel.generated-when-enabled')}
              showLabel={t('mcpSettingsPanel.show')}
              hideLabel={t('mcpSettingsPanel.hide')}
              containerClassName="flex-1"
              className="font-mono text-mono-ui"
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => void copyText('token', mcpConfig.token)}
              disabled={!hasToken}
              aria-label={t('mcpSettingsPanel.copy-token')}
            >
              {copiedKey === 'token' ? (
                <CircleCheckBig className="size-4 text-status-green" />
              ) : (
                <Copy className="size-4 text-secondary" />
              )}
            </Button>
          </div>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('mcpSettingsPanel.connection')}>
        {readinessHint && (
          <SettingsNotice tone="warning" live={false} icon={<CircleAlert />}>
            {readinessHint}
          </SettingsNotice>
        )}
        <SettingsCard>
          <div className="flex items-center gap-3 px-3.5 py-2.5">
            <span className="w-36 shrink-0 text-label-sm font-medium text-secondary">
              Streamable HTTP {/* i18n-allow-literal */}
            </span>
            <code className="min-w-0 flex-1 truncate font-mono text-mono-ui text-foreground">
              {mcpHttpUrl ?? t('settings:mcpSettingsPanel.url-unavailable')}
            </code>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={!hasValidUrl}
              onClick={() => {
                if (mcpHttpUrl) void copyText('http', mcpHttpUrl);
              }}
              aria-label={t('mcpSettingsPanel.copy-streamable-http-url')}
            >
              {copiedKey === 'http' ? (
                <CircleCheckBig className="size-3.5 text-status-green" />
              ) : (
                <Copy className="size-3.5 text-secondary" />
              )}
            </Button>
          </div>
          <SettingsDivider />
          <div className="flex items-center gap-3 px-3.5 py-2.5">
            <span className="w-36 shrink-0 text-label-sm font-medium text-secondary">
              SSE ({t('mcpSettingsPanel.legacy')})
            </span>
            <code className="min-w-0 flex-1 truncate font-mono text-mono-ui text-foreground">
              {mcpSseUrl ?? t('settings:mcpSettingsPanel.url-unavailable')}
            </code>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={!hasValidUrl}
              onClick={() => {
                if (mcpSseUrl) void copyText('sse', mcpSseUrl);
              }}
              aria-label={t('mcpSettingsPanel.copy-sse-url')}
            >
              {copiedKey === 'sse' ? (
                <CircleCheckBig className="size-3.5 text-status-green" />
              ) : (
                <Copy className="size-3.5 text-secondary" />
              )}
            </Button>
          </div>
          <SettingsDivider />
          <div className="space-y-3 px-3.5 py-3.5">
            <div>
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-label font-medium text-foreground">
                  {t('mcpSettingsPanel.copy-agent-config-json')}
                </span>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={!canCopyConfig}
                  title={readinessHint ?? undefined}
                  onClick={() => void copyText('json', agentConfigJson)}
                >
                  <Copy className="size-3.5" />
                  <span>
                    {copiedKey === 'json'
                      ? t('mcpSettingsPanel.copied')
                      : t('mcpSettingsPanel.copy-json')}
                  </span>
                </Button>
              </div>
              <pre className="overflow-x-auto rounded-md bg-sunken p-3 font-mono text-mono-ui text-secondary shadow-elev-0">
                {maskToken(agentConfigJson)}
              </pre>
              <p className="mt-1.5 text-label-sm text-secondary">
                {t('mcpSettingsPanel.prefer-streamable-http-json-above-if-the-client')}
              </p>
            </div>

            <div>
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-label font-medium text-foreground">
                  {t('mcpSettingsPanel.sse-compatible-config-json')}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!canCopyConfig}
                  title={readinessHint ?? undefined}
                  onClick={() => void copyText('sse-json', agentSseConfigJson)}
                >
                  <Copy className="size-3.5" />
                  <span>
                    {copiedKey === 'sse-json'
                      ? t('mcpSettingsPanel.copied')
                      : t('mcpSettingsPanel.copy-sse-json')}
                  </span>
                </Button>
              </div>
              <pre className="overflow-x-auto rounded-md bg-sunken p-3 font-mono text-mono-ui text-secondary shadow-elev-0">
                {maskToken(agentSseConfigJson)}
              </pre>
            </div>
          </div>
        </SettingsCard>
      </SettingsSection>

      <SettingsDisclosure title={t('mcpSettingsPanel.protocol-and-tool-reference')}>
        <p>{t('mcpSettingsPanel.read-only-tools-gsm-status-gsm-search-repos-gsm')}</p>
        <p>{t('mcpSettingsPanel.optional-gsm-vector-search-when-vector-search-is')}</p>
        <p>{t('mcpSettingsPanel.sse-protocol-note')}</p>
      </SettingsDisclosure>

      <Modal
        isOpen={Boolean(previewData)}
        onClose={() => clearPreview?.()}
        title={t('settings:mcpSettingsPanel.diff-preview-title', {
          client: previewData?.clientName ?? '',
        })}
        maxWidth="max-w-3xl"
        scrollable
        dialogTestId="mcp-diff-preview-modal"
        footer={
          previewData ? (
            <div className="flex items-center justify-end gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => clearPreview?.()}>
                {t('common:githubStatus.cancel')}
              </Button>
              {previewData.ok && previewData.clientId && (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={isClientApplying(previewData.clientId)}
                  onClick={() => void handleApplyClient?.(previewData.clientId!)}
                >
                  {isClientApplying(previewData.clientId) && (
                    <LoaderCircle className="size-3.5 animate-spin" />
                  )}
                  <span>{t('settings:mcpSettingsPanel.confirm-write-config')}</span>
                </Button>
              )}
            </div>
          ) : undefined
        }
      >
        {previewData && (
          <div className="space-y-3">
            <div className="rounded-md bg-sunken px-3 py-2 text-caption text-secondary">
              <div className="truncate font-mono" title={previewData.configPath}>
                {previewData.configPath}
              </div>
              <p className="mt-1 text-tertiary">
                {t('settings:mcpSettingsPanel.diff-backup-notice')}
              </p>
            </div>

            {!previewData.ok ? (
              <div className="space-y-2 rounded-md border border-destructive/40 bg-destructive-tint/30 p-3 text-label-sm text-destructive">
                <p>{previewData.error || t('settings:mcpSettingsPanel.client-json-invalid')}</p>
                {previewData.configDir && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void handleOpenClientConfigDir?.(previewData.configDir!)}
                  >
                    <FolderOpen className="size-3.5" />
                    <span>{t('settings:mcpSettingsPanel.open-config-dir')}</span>
                  </Button>
                )}
              </div>
            ) : (
              <pre className="overflow-x-auto rounded-md border border-subtle bg-sunken p-3 font-mono text-caption leading-5">
                {(previewData.diffLines ?? []).map((line, index) => (
                  <div
                    key={index}
                    className={
                      line.type === 'added'
                        ? 'bg-success-tint/50 text-success'
                        : line.type === 'removed'
                          ? 'bg-destructive-tint/50 text-destructive'
                          : 'text-secondary'
                    }
                  >
                    {line.type === 'added' ? '+ ' : line.type === 'removed' ? '- ' : '  '}
                    {maskToken(line.text)}
                  </div>
                ))}
              </pre>
            )}
          </div>
        )}
      </Modal>
    </SettingsPageStack>
  );
};

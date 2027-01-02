import { TranslateFn } from '../../i18n/useT';
import { formatDate, parseValidDate } from '../../i18n/format';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { Input } from '../ui/input';
import { PasswordInput } from '../ui/password-input';
import { Switch } from '../ui/switch';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';
import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  CircleAlert,
  Clock,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  GitMerge,
  KeyRound,
  Link2,
  Lock,
  MinusCircle,
  RefreshCw,
  ShieldCheck,
  TriangleAlert,
  Unlink,
  Upload,
  UserCheck,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { CLASSIC_TOKEN_URL } from '../GitHubTokenPermissions';
import { IncludeKeysToggle } from './IncludeKeysToggle';
import { BackupSnapshotPickerModal } from './BackupSnapshotPickerModal';
import { useBackupActions } from '../../features/settings/hooks/useBackupActions';
import { useGistSyncActions } from '../../features/settings/hooks/useGistSyncActions';
import {
  hasMaskedSecrets,
  useDataManagementActions,
} from '../../features/settings/hooks/useDataManagementActions';
import { DataBackupSubPanel } from './data-management/DataBackupSubPanel';
import type { BackupSnapshot } from '../../features/settings/application/backupSnapshots';
import type { AtomicRestoreOptions } from '../../features/settings/application/workspaceBackup';
import type { GistSyncModuleKey } from '../../types';
import { navigateToSettingsTab } from '../../utils/settingsNavigation';
import {
  SettingsCard,
  SettingsDivider,
  SettingsNotice,
  SettingsPageStack,
  SettingsRow,
  SettingsSection,
} from './SettingsPrimitives';

interface BackupPanelProps {
  t: TranslateFn;
}

function formatShortGistId(gistId: string): string {
  if (gistId.length <= 14) return gistId;
  return `${gistId.slice(0, 8)}...${gistId.slice(-4)}`;
}

const GIST_MODULE_ORDER: readonly GistSyncModuleKey[] = ['settings', 'annotations', 'aiAnalysis'];

export const BackupPanel: React.FC<BackupPanelProps> = ({ t }) => {
  const lastBackup = useAppStore((state) => state.lastBackup);
  const lastBackupDate = parseValidDate(lastBackup);
  const language = useAppStore((state) => state.language);
  const {
    activeConfig,
    isBackingUp,
    isLoadingSnapshots,
    isRestoring,
    backup,
    listSnapshots,
    inspectSnapshot,
    restoreSnapshot,
  } = useBackupActions();
  const gistSync = useGistSyncActions();
  const dataActions = useDataManagementActions(t);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [snapshots, setSnapshots] = useState<BackupSnapshot[]>([]);
  const [selectedFilename, setSelectedFilename] = useState('');
  const [bindInput, setBindInput] = useState('');
  const [copiedGistId, setCopiedGistId] = useState(false);
  const [keepCurrentWebDAVOnGistRestore, setKeepCurrentWebDAVOnGistRestore] = useState(true);
  const [gistRestoreMode, setGistRestoreMode] = useState<'merge' | 'replace'>('merge');
  const [conflictAction, setConflictAction] = useState<'merge-push' | 'pull-restore'>('merge-push');
  const restoreTriggerRef = useRef<HTMLButtonElement | null>(null);
  const skipFocusReturnRef = useRef(false);
  const copyTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeConfigId = activeConfig?.id ?? null;
  const activeConfigIdRef = useRef<string | null>(activeConfigId);
  const prevConfigIdRef = useRef<string | null>(activeConfigId);
  const listRequestIdRef = useRef(0);
  const isMountedRef = useRef(true);
  const isListingInFlightRef = useRef(false);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      listRequestIdRef.current += 1;
      if (copyTimeoutRef.current) {
        clearTimeout(copyTimeoutRef.current);
      }
    };
  }, []);

  useEffect(() => {
    activeConfigIdRef.current = activeConfigId;
    if (prevConfigIdRef.current !== activeConfigId) {
      prevConfigIdRef.current = activeConfigId;
      listRequestIdRef.current += 1;
      isListingInFlightRef.current = false;
      setPickerOpen(false);
      setSnapshots([]);
      setSelectedFilename('');
    }
  }, [activeConfigId]);

  useEffect(() => {
    if (gistSync.pendingInspection) {
      setGistRestoreMode('merge');
    }
  }, [gistSync.pendingInspection]);

  const activePendingConflict = gistSync.pendingConflict;
  useEffect(() => {
    if (activePendingConflict) {
      setConflictAction('merge-push');
    }
  }, [activePendingConflict]);

  const handleOpenRestorePicker = async () => {
    if (isListingInFlightRef.current || isRestoring || !activeConfigId) return;
    isListingInFlightRef.current = true;
    const requestId = ++listRequestIdRef.current;
    const requestConfigId = activeConfigId;
    try {
      const listed = await listSnapshots();
      if (
        !isMountedRef.current ||
        listRequestIdRef.current !== requestId ||
        activeConfigIdRef.current !== requestConfigId
      ) {
        return;
      }
      if (!listed || listed.length === 0) return;
      setSnapshots(listed);
      setSelectedFilename(listed[0].filename);
      skipFocusReturnRef.current = false;
      setPickerOpen(true);
    } finally {
      if (listRequestIdRef.current === requestId) {
        isListingInFlightRef.current = false;
      }
    }
  };

  const handleConfirmRestore = (
    snapshot: BackupSnapshot,
    formattedTimestamp?: string,
    options?: AtomicRestoreOptions,
  ) => {
    if (isRestoring || !activeConfigIdRef.current) return;
    skipFocusReturnRef.current = true;
    setPickerOpen(false);
    void restoreSnapshot(snapshot, formattedTimestamp, options);
  };

  const handleCopyManifestGistId = async () => {
    const id = gistSync.config.manifestGistId;
    if (!id) return;
    try {
      await navigator.clipboard.writeText(id);
      setCopiedGistId(true);
      if (copyTimeoutRef.current) {
        clearTimeout(copyTimeoutRef.current);
      }
      copyTimeoutRef.current = setTimeout(() => {
        setCopiedGistId(false);
      }, 1500);
    } catch {
      // Clipboard API may be unavailable in restricted contexts
    }
  };

  const handleBindManifest = async () => {
    const ok = await gistSync.bindManifest(bindInput);
    if (ok) {
      setBindInput('');
    }
  };

  const restoreBusy = isLoadingSnapshots || isRestoring;
  const gistLastSyncedDate = parseValidDate(gistSync.config.lastSyncedAt);
  const gistSyncPushDisabled =
    !gistSync.isAuthenticated ||
    !gistSync.isBound ||
    gistSync.isOwnerMismatch ||
    gistSync.config.requiresInitialPull ||
    gistSync.isBusy;
  const gistSyncPullDisabled =
    !gistSync.isAuthenticated || !gistSync.isBound || gistSync.isOwnerMismatch || gistSync.isBusy;

  const getModuleLabel = (key: GistSyncModuleKey): string => {
    switch (key) {
      case 'settings':
        return t('settings:gistSync.module-settings-title');
      case 'annotations':
        return t('settings:gistSync.module-annotations-title');
      case 'aiAnalysis':
        return t('settings:gistSync.module-ai-title');
    }
  };

  return (
    <SettingsPageStack>
      <SettingsSection title={t('backupPanel.backup-restore')}>
        <IncludeKeysToggle t={t} />
      </SettingsSection>

      <DataBackupSubPanel
        t={t}
        dataStats={[]}
        exportItems={dataActions.exportItems}
        selectedExportTypes={dataActions.selectedExportTypes}
        onToggleExportType={dataActions.toggleExportType}
        isExporting={dataActions.isExporting}
        onExportSelected={dataActions.handleExportSelected}
        onImportFile={dataActions.processImportFile}
        onImportFileChange={dataActions.handleImportFile}
        importPreview={dataActions.importPreview}
        isImporting={dataActions.isImporting}
        importingMode={dataActions.importingMode}
        onCloseImportPreview={dataActions.closeImportPreview}
        onImportMerge={dataActions.handleImportMerge}
        onImportReplace={dataActions.handleImportReplace}
        hasMaskedSecrets={hasMaskedSecrets}
        hideOverview
        hideIncludeKeysToggle
      />

      <SettingsSection
        title={t('settings:gistSync.section-title')}
        description={t('settings:gistSync.section-desc')}
      >
        {!gistSync.isAuthenticated && (
          <SettingsNotice tone="warning" icon={<CircleAlert />} live={false}>
            <p className="font-medium text-foreground">
              {t('settings:gistSync.auth-required-title')}
            </p>
            <p className="mt-0.5 text-secondary">{t('settings:gistSync.auth-required-desc')}</p>
          </SettingsNotice>
        )}

        <SettingsNotice
          tone="neutral"
          icon={<KeyRound />}
          live={false}
          action={
            <a
              href={CLASSIC_TOKEN_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 whitespace-nowrap text-label-sm font-medium text-accent-text hover:underline"
            >
              <span>{t('settings:gistSync.token-permission-link')}</span>
              <ExternalLink className="size-3.5" aria-hidden />
            </a>
          }
        >
          <p className="font-medium text-foreground">
            {t('settings:gistSync.token-permission-title')}
          </p>
          <p className="mt-0.5 text-secondary">{t('settings:gistSync.token-permission-desc')}</p>
        </SettingsNotice>

        {gistSync.isAuthenticated && gistSync.isOwnerMismatch && (
          <SettingsNotice tone="warning" icon={<CircleAlert />} role="alert">
            <p className="font-medium text-foreground">
              {t('settings:gistSync.owner-mismatch-title')}
            </p>
            <p className="mt-0.5 text-secondary">
              {t('settings:gistSync.owner-mismatch-desc', {
                boundOwner: gistSync.config.ownerLogin ?? '',
                currentOwner: gistSync.ownerLogin ?? '',
              })}
            </p>
          </SettingsNotice>
        )}

        {gistSync.isAuthenticated &&
          gistSync.isBound &&
          !gistSync.isOwnerMismatch &&
          gistSync.config.requiresInitialPull && (
            <SettingsNotice tone="warning" icon={<ShieldCheck />} role="status">
              <p className="text-foreground">{t('settings:gistSync.pull-first-notice')}</p>
            </SettingsNotice>
          )}

        {gistSync.lastError && (
          <SettingsNotice tone="destructive" icon={<CircleAlert />} role="alert">
            <p className="text-foreground">{gistSync.lastError}</p>
          </SettingsNotice>
        )}

        <SettingsCard>
          {!gistSync.isBound ? (
            <>
              <SettingsRow
                icon={<Cloud />}
                title={t('settings:gistSync.create-bind-title')}
                description={t('settings:gistSync.create-bind-desc')}
              >
                <Button
                  type="button"
                  variant="primary"
                  size="md"
                  onClick={() => void gistSync.createAndBind()}
                  disabled={!gistSync.isAuthenticated || gistSync.isBusy}
                  aria-busy={gistSync.isCreating}
                >
                  {gistSync.isCreating ? (
                    <RefreshCw className="size-4 animate-spin" />
                  ) : (
                    <Cloud className="size-4" />
                  )}
                  <span>
                    {gistSync.isCreating
                      ? t('settings:gistSync.creating')
                      : t('settings:gistSync.create-bind-button')}
                  </span>
                </Button>
              </SettingsRow>
              <SettingsDivider />
              <SettingsRow
                icon={<Link2 />}
                title={t('settings:gistSync.bind-existing-title')}
                description={t('settings:gistSync.bind-existing-desc')}
                controlLayout="stack-on-mobile"
              >
                <div className="flex items-center gap-2">
                  <Input
                    value={bindInput}
                    onChange={(event) => setBindInput(event.target.value)}
                    placeholder={t('settings:gistSync.bind-existing-placeholder')}
                    aria-label={t('settings:gistSync.bind-existing-title')}
                    disabled={!gistSync.isAuthenticated || gistSync.isBusy}
                    className="w-56 font-mono text-xs"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="md"
                    onClick={() => void handleBindManifest()}
                    disabled={!gistSync.isAuthenticated || gistSync.isBusy || !bindInput.trim()}
                    aria-busy={gistSync.isBinding}
                  >
                    {gistSync.isBinding ? (
                      <RefreshCw className="size-4 animate-spin" />
                    ) : (
                      <Link2 className="size-4" />
                    )}
                    <span>
                      {gistSync.isBinding
                        ? t('settings:gistSync.binding')
                        : t('settings:gistSync.bind-existing-button')}
                    </span>
                  </Button>
                </div>
              </SettingsRow>
              <SettingsDivider />
              <SettingsRow
                icon={<KeyRound />}
                title={t('settings:gistSync.encryption-title')}
                description={t('settings:gistSync.encryption-desc')}
              >
                <div className="flex items-center gap-2.5">
                  <Switch
                    checked={gistSync.config.encryptionEnabled}
                    onCheckedChange={gistSync.setEncryptionEnabled}
                    disabled={!gistSync.isAuthenticated || gistSync.isBusy}
                    aria-label={t('settings:gistSync.encryption-title')}
                  />
                  <PasswordInput
                    value={gistSync.passphrase}
                    onChange={(event) => gistSync.setPassphrase(event.target.value)}
                    placeholder={t('settings:gistSync.passphrase-placeholder')}
                    aria-label={t('settings:gistSync.passphrase-placeholder')}
                    disabled={
                      !gistSync.isAuthenticated ||
                      !gistSync.config.encryptionEnabled ||
                      gistSync.isBusy
                    }
                    className="w-44"
                  />
                </div>
              </SettingsRow>
            </>
          ) : (
            <>
              <SettingsRow
                icon={<UserCheck />}
                title={t('settings:gistSync.account-binding-title')}
                description={
                  gistLastSyncedDate
                    ? t('settings:gistSync.account-binding-desc-synced', {
                        login: gistSync.config.ownerLogin ?? gistSync.ownerLogin ?? '',
                        time: formatDate(gistLastSyncedDate, language, {
                          dateStyle: 'medium',
                          timeStyle: 'short',
                        }),
                      })
                    : t('settings:gistSync.account-binding-desc', {
                        login: gistSync.config.ownerLogin ?? gistSync.ownerLogin ?? '',
                      })
                }
              >
                <div className="flex items-center gap-2">
                  {gistSync.config.manifestGistId && (
                    <div className="flex items-center gap-1.5 rounded-md border border-subtle bg-sunken px-2.5 py-1">
                      <span
                        className="font-mono text-xs text-foreground select-all"
                        title={gistSync.config.manifestGistId}
                      >
                        {formatShortGistId(gistSync.config.manifestGistId)}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopyManifestGistId()}
                        title={t('settings:gistSync.copy-gist-id')}
                        aria-label={t('settings:gistSync.copy-gist-id')}
                        className="inline-flex items-center text-secondary transition-colors hover:text-foreground"
                      >
                        {copiedGistId ? (
                          <Check className="size-3.5 text-status-green" />
                        ) : (
                          <Copy className="size-3.5" />
                        )}
                      </button>
                    </div>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => void gistSync.unbind()}
                    disabled={gistSync.isBusy}
                    className="text-destructive hover:bg-destructive-tint hover:text-destructive"
                  >
                    <Unlink className="size-3.5" />
                    <span>{t('settings:gistSync.unbind-button')}</span>
                  </Button>
                </div>
              </SettingsRow>
              <SettingsDivider />
              <div className="px-3.5 py-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-label-sm font-medium text-secondary">
                    {t('settings:gistSync.modules-status-title')}
                  </span>
                  <span className="font-mono text-[11px] text-tertiary">
                    {t('settings:gistSync.modules-prefix-hint')}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2.5">
                  {GIST_MODULE_ORDER.map((moduleKey) => {
                    const meta = gistSync.config.modules[moduleKey];
                    const syncedDate = parseValidDate(meta.lastSyncedAt ?? meta.updatedAt);
                    return (
                      <div
                        key={moduleKey}
                        className="rounded-md border border-subtle bg-sunken/70 px-3 py-2"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="truncate text-label-sm font-medium text-foreground">
                            {getModuleLabel(moduleKey)}
                          </span>
                          <div className="flex shrink-0 items-center gap-1">
                            {meta.encrypted && (
                              <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                                {t('settings:gistSync.badge-encrypted')}
                              </Badge>
                            )}
                            {meta.compressed && (
                              <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                                {t('settings:gistSync.badge-compressed')}
                              </Badge>
                            )}
                          </div>
                        </div>
                        <p className="mt-1 text-[11px] text-secondary tabular-nums">
                          {syncedDate
                            ? formatDate(syncedDate, language, {
                                dateStyle: 'short',
                                timeStyle: 'short',
                              })
                            : t('settings:gistSync.module-not-synced')}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </div>
              <SettingsDivider />
              <SettingsRow
                icon={<KeyRound />}
                title={t('settings:gistSync.encryption-title')}
                description={
                  !gistSync.config.encryptionEnabled && gistSync.remoteHasEncryptedModules
                    ? t('settings:gistSync.encryption-desc-remote-encrypted')
                    : t('settings:gistSync.encryption-desc')
                }
              >
                <div className="flex items-center gap-2.5">
                  <Switch
                    checked={gistSync.config.encryptionEnabled}
                    onCheckedChange={gistSync.setEncryptionEnabled}
                    disabled={!gistSync.isAuthenticated || gistSync.isBusy}
                    aria-label={t('settings:gistSync.encryption-title')}
                  />
                  <PasswordInput
                    value={gistSync.passphrase}
                    onChange={(event) => gistSync.setPassphrase(event.target.value)}
                    placeholder={
                      !gistSync.config.encryptionEnabled && gistSync.remoteHasEncryptedModules
                        ? t('settings:gistSync.decryption-passphrase-placeholder')
                        : t('settings:gistSync.passphrase-placeholder')
                    }
                    aria-label={
                      !gistSync.config.encryptionEnabled && gistSync.remoteHasEncryptedModules
                        ? t('settings:gistSync.decryption-passphrase-placeholder')
                        : t('settings:gistSync.passphrase-placeholder')
                    }
                    disabled={!gistSync.isAuthenticated || gistSync.isBusy}
                    className="w-44"
                  />
                </div>
              </SettingsRow>
              <SettingsDivider />
              <SettingsRow
                icon={<Download />}
                title={t('settings:gistSync.pull-title')}
                description={t('settings:gistSync.pull-desc')}
              >
                <Button
                  type="button"
                  variant="primary"
                  size="md"
                  onClick={() => void gistSync.preparePull()}
                  disabled={gistSyncPullDisabled}
                  aria-busy={gistSync.isPulling || gistSync.isRestoring}
                >
                  {gistSync.isPulling || gistSync.isRestoring ? (
                    <RefreshCw className="size-4 animate-spin" />
                  ) : (
                    <Download className="size-4" />
                  )}
                  <span>
                    {gistSync.isPulling
                      ? t('settings:gistSync.pulling')
                      : gistSync.isRestoring
                        ? t('backupPanel.restoring')
                        : t('settings:gistSync.pull-button')}
                  </span>
                </Button>
              </SettingsRow>
              <SettingsDivider />
              <SettingsRow
                icon={<Upload />}
                title={t('settings:gistSync.push-title')}
                description={t('settings:gistSync.push-desc')}
              >
                <Button
                  type="button"
                  variant="outline"
                  size="md"
                  onClick={() => void gistSync.push()}
                  disabled={gistSyncPushDisabled}
                  aria-busy={gistSync.isPushing}
                >
                  {gistSync.isPushing ? (
                    <RefreshCw className="size-4 animate-spin" />
                  ) : (
                    <Upload className="size-4" />
                  )}
                  <span>
                    {gistSync.isPushing
                      ? t('settings:gistSync.pushing')
                      : gistSync.config.requiresInitialPull
                        ? t('settings:gistSync.push-button-locked')
                        : t('settings:gistSync.push-button')}
                  </span>
                </Button>
              </SettingsRow>
            </>
          )}
        </SettingsCard>

        <SettingsCard className="px-3.5 py-3">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <div className="flex items-center gap-1.5 text-label-sm font-medium text-foreground">
                <CheckCircle2 className="size-3.5 shrink-0 text-status-green" />
                <span>{t('settings:gistSync.scope-included-title')}</span>
              </div>
              <ul className="mt-1.5 space-y-1 text-label-sm text-secondary">
                <li>
                  •{' '}
                  {t('settings:gistSync.scope-included-settings', {
                    categories: gistSync.localStats.customCategoryCount,
                    subscriptions: gistSync.localStats.releaseSubscriptionCount,
                  })}
                </li>
                <li>
                  •{' '}
                  {t('settings:gistSync.scope-included-annotations', {
                    count: gistSync.localStats.annotatedRepoCount,
                  })}
                </li>
                <li>
                  •{' '}
                  {t('settings:gistSync.scope-included-ai', {
                    count: gistSync.localStats.aiAnalyzedRepoCount,
                  })}
                </li>
              </ul>
            </div>
            <div>
              <div className="flex items-center gap-1.5 text-label-sm font-medium text-foreground">
                <MinusCircle className="size-3.5 shrink-0 text-tertiary" />
                <span>{t('settings:gistSync.scope-excluded-title')}</span>
              </div>
              <ul className="mt-1.5 space-y-1 text-label-sm text-secondary">
                <li>• {t('settings:gistSync.scope-excluded-releases')}</li>
                <li>• {t('settings:gistSync.scope-excluded-caches')}</li>
                <li>• {t('settings:gistSync.scope-excluded-native-repos')}</li>
              </ul>
            </div>
          </div>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('backupPanel.webdav-cloud-snapshots')}>
        {!activeConfig && (
          <SettingsNotice
            tone="warning"
            icon={<CircleAlert />}
            role="alert"
            action={
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => navigateToSettingsTab('webdav')}
                className="whitespace-nowrap"
              >
                {t('backupPanel.configure-webdav')}
              </Button>
            }
          >
            <p className="font-medium text-foreground">
              {t('backupPanel.please-configure-and-activate-webdav-service-fir')}
            </p>
            <p className="mt-0.5 text-secondary">
              {t('backupPanel.backup-and-restore-features-require-webdav-servi')}
            </p>
          </SettingsNotice>
        )}

        <SettingsCard>
          {lastBackupDate && (
            <>
              <SettingsRow icon={<Clock />} title={t('backupPanel.last-backup')}>
                <span className="text-label-sm text-secondary tabular-nums">
                  {formatDate(lastBackupDate, language, {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })}
                </span>
              </SettingsRow>
              <SettingsDivider />
            </>
          )}
          <SettingsRow
            icon={<Upload />}
            title={t('backupPanel.backup-data')}
            description={t('backupPanel.backup-data-to-webdav')}
          >
            <Button
              type="button"
              variant="primary"
              size="md"
              onClick={backup}
              disabled={isBackingUp || !activeConfig}
            >
              {isBackingUp ? (
                <RefreshCw className="size-4 animate-spin" />
              ) : (
                <Upload className="size-4" />
              )}
              <span>
                {isBackingUp ? t('backupPanel.backing-up') : t('backupPanel.start-backup')}
              </span>
            </Button>
          </SettingsRow>
          <SettingsDivider />
          <SettingsRow
            icon={<Download />}
            title={t('backupPanel.restore-data')}
            description={t('backupPanel.restore-data-from-webdav')}
          >
            <Button
              ref={restoreTriggerRef}
              type="button"
              variant="outline"
              size="md"
              onClick={handleOpenRestorePicker}
              disabled={restoreBusy || !activeConfig}
              aria-busy={restoreBusy}
            >
              {restoreBusy ? (
                <RefreshCw className="size-4 animate-spin" />
              ) : (
                <Download className="size-4" />
              )}
              <span>
                {isLoadingSnapshots
                  ? t('backupPanel.loading-snapshots')
                  : isRestoring
                    ? t('backupPanel.restoring')
                    : t('backupPanel.start-restore')}
              </span>
            </Button>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('backupPanel.backup-includes')}>
        <SettingsCard className="px-3.5 py-3">
          <div className="space-y-3">
            <div>
              <p className="text-label-sm font-medium text-foreground">
                {t('settings:gistSync.compare-full-title')}
              </p>
              <ul className="mt-1 space-y-1 text-label-sm text-secondary">
                <li>• {t('backupPanel.github-stars-repository-list')}</li>
                <li>• {t('backupPanel.release-information')}</li>
                <li>• {t('backupPanel.custom-categories')}</li>
                <li>• {t('backupPanel.ai-service-configurations')}</li>
                <li>• {t('backupPanel.webdav-configurations')}</li>
                <li>• {t('backupPanel.release-subscriptions-sources-read-state')}</li>
                <li>• {t('settings:backupPanel.backup-includes-workspace-prefs')}</li>
                <li>• {t('settings:backupPanel.backup-includes-filters-and-channels')}</li>
              </ul>
            </div>
            <SettingsDivider />
            <div>
              <p className="text-label-sm font-medium text-foreground">
                {t('settings:gistSync.compare-gist-title')}
              </p>
              <p className="mt-1 text-label-sm text-secondary">
                {t('settings:gistSync.compare-gist-desc')}
              </p>
            </div>
          </div>
        </SettingsCard>
      </SettingsSection>

      <Dialog
        open={Boolean(gistSync.pendingInspection)}
        onOpenChange={(open) => {
          if (!open && !gistSync.isRestoring) {
            gistSync.cancelPull();
          }
        }}
      >
        <DialogContent
          className="flex max-h-[85vh] max-w-xl flex-col gap-3 overflow-hidden"
          data-testid="gist-restore-dialog"
        >
          <DialogHeader className="shrink-0">
            <DialogTitle>{t('settings:gistSync.restore-dialog-title')}</DialogTitle>
            <DialogDescription>{t('settings:gistSync.restore-dialog-desc')}</DialogDescription>
          </DialogHeader>

          {gistSync.pendingInspection && (
            <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto pr-1">
              {gistSync.pendingRestoreDiff && (
                <div className="overflow-hidden rounded-lg border border-subtle bg-sunken/60">
                  <table className="w-full border-collapse text-left text-label-sm">
                    <thead>
                      <tr className="border-b border-subtle bg-sunken text-xs text-secondary">
                        <th className="px-3 py-1.5 font-medium">
                          {t('settings:gistSync.compare-col-type')}
                        </th>
                        <th className="px-3 py-1.5 text-right font-medium">
                          {t('settings:gistSync.compare-col-local')}
                        </th>
                        <th className="px-3 py-1.5 text-right font-medium">
                          {t('settings:gistSync.compare-col-remote')}
                        </th>
                        <th className="px-3 py-1.5 text-right font-medium">
                          {t('settings:gistSync.compare-col-local-only')}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-subtle tabular-nums">
                      <tr>
                        <td className="px-3 py-1.5 font-medium text-foreground">
                          {t('settings:gistSync.compare-row-categories')}
                        </td>
                        <td className="px-3 py-1.5 text-right text-foreground">
                          {gistSync.pendingRestoreDiff.localCustomCategoryCount}
                        </td>
                        <td className="px-3 py-1.5 text-right text-secondary">
                          {gistSync.pendingRestoreDiff.remoteCustomCategoryCount}
                        </td>
                        <td className="px-3 py-1.5 text-right font-medium text-accent-text">
                          {gistSync.pendingRestoreDiff.localOnlyCustomCategoryCount > 0
                            ? `+${gistSync.pendingRestoreDiff.localOnlyCustomCategoryCount}`
                            : '0'}
                        </td>
                      </tr>
                      <tr>
                        <td className="px-3 py-1.5 font-medium text-foreground">
                          {t('settings:gistSync.compare-row-subscriptions')}
                        </td>
                        <td className="px-3 py-1.5 text-right text-foreground">
                          {gistSync.pendingRestoreDiff.localReleaseSubscriptionCount}
                        </td>
                        <td className="px-3 py-1.5 text-right text-secondary">
                          {gistSync.pendingRestoreDiff.remoteReleaseSubscriptionCount}
                        </td>
                        <td className="px-3 py-1.5 text-right font-medium text-accent-text">
                          {gistSync.pendingRestoreDiff.localOnlyReleaseSubscriptionCount > 0
                            ? `+${gistSync.pendingRestoreDiff.localOnlyReleaseSubscriptionCount}`
                            : '0'}
                        </td>
                      </tr>
                      <tr>
                        <td className="px-3 py-1.5 font-medium text-foreground">
                          {t('settings:gistSync.compare-row-annotations')}
                        </td>
                        <td className="px-3 py-1.5 text-right text-foreground">
                          {gistSync.pendingRestoreDiff.localAnnotatedRepoCount}
                        </td>
                        <td className="px-3 py-1.5 text-right text-secondary">
                          {gistSync.pendingRestoreDiff.remoteAnnotatedRepoCount}
                        </td>
                        <td className="px-3 py-1.5 text-right font-medium text-accent-text">
                          {gistSync.pendingRestoreDiff.localOnlyAnnotatedRepoCount > 0
                            ? `+${gistSync.pendingRestoreDiff.localOnlyAnnotatedRepoCount}`
                            : '0'}
                        </td>
                      </tr>
                      <tr>
                        <td className="px-3 py-1.5 font-medium text-foreground">
                          {t('settings:gistSync.compare-row-ai')}
                        </td>
                        <td className="px-3 py-1.5 text-right text-foreground">
                          {gistSync.pendingRestoreDiff.localAiAnalyzedRepoCount}
                        </td>
                        <td className="px-3 py-1.5 text-right text-secondary">
                          {gistSync.pendingRestoreDiff.remoteAiAnalyzedRepoCount}
                        </td>
                        <td className="px-3 py-1.5 text-right font-medium text-accent-text">
                          {gistSync.pendingRestoreDiff.localOnlyAiAnalyzedRepoCount > 0
                            ? `+${gistSync.pendingRestoreDiff.localOnlyAiAnalyzedRepoCount}`
                            : '0'}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              )}

              <div
                className="space-y-2"
                role="radiogroup"
                aria-label={t('settings:gistSync.restore-mode-label')}
              >
                <label
                  className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 transition-colors ${
                    gistRestoreMode === 'merge'
                      ? 'border-accent-solid bg-accent-tint/40 ring-1 ring-accent-solid/40'
                      : 'border-subtle bg-raised hover:bg-sunken/50'
                  }`}
                >
                  <input
                    type="radio"
                    name="gist_restore_mode"
                    value="merge"
                    checked={gistRestoreMode === 'merge'}
                    onChange={() => setGistRestoreMode('merge')}
                    className="mt-1 accent-accent-solid"
                    data-testid="gist-restore-mode-merge"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-label-sm font-semibold text-foreground">
                      {t('settings:gistSync.restore-mode-merge-title')}
                    </div>
                    <p className="mt-0.5 text-xs text-secondary">
                      {t('settings:gistSync.restore-mode-merge-desc')}
                    </p>
                  </div>
                </label>

                <label
                  className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 transition-colors ${
                    gistRestoreMode === 'replace'
                      ? 'border-destructive bg-destructive-tint/40 ring-1 ring-destructive/40'
                      : 'border-subtle bg-raised hover:bg-sunken/50'
                  }`}
                >
                  <input
                    type="radio"
                    name="gist_restore_mode"
                    value="replace"
                    checked={gistRestoreMode === 'replace'}
                    onChange={() => setGistRestoreMode('replace')}
                    className="mt-1 accent-destructive"
                    data-testid="gist-restore-mode-replace"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-label-sm font-semibold text-foreground">
                        {t('settings:gistSync.restore-mode-replace-title')}
                      </span>
                      <Badge
                        variant="outline"
                        className="border-destructive/30 bg-destructive-tint px-1.5 py-0 text-[10px] text-destructive"
                      >
                        {t('settings:gistSync.restore-mode-replace-badge')}
                      </Badge>
                    </div>
                    <p className="mt-0.5 text-xs text-secondary">
                      {t('settings:gistSync.restore-mode-replace-desc')}
                    </p>
                  </div>
                </label>
              </div>

              {gistRestoreMode === 'replace' &&
                gistSync.pendingRestoreDiff &&
                (gistSync.pendingRestoreDiff.localOnlyAnnotatedRepoCount > 0 ||
                  gistSync.pendingRestoreDiff.localOnlyAiAnalyzedRepoCount > 0 ||
                  gistSync.pendingRestoreDiff.localOnlyCustomCategoryCount > 0 ||
                  gistSync.pendingRestoreDiff.localOnlyReleaseSubscriptionCount > 0) && (
                  <SettingsNotice
                    tone="destructive"
                    icon={<TriangleAlert />}
                    role="alert"
                    data-testid="gist-restore-replace-warning"
                  >
                    <p className="font-medium text-foreground">
                      {t('settings:gistSync.restore-replace-warning-title')}
                    </p>
                    <p className="mt-0.5 text-secondary">
                      {t('settings:gistSync.restore-replace-warning-desc', {
                        annotations: gistSync.pendingRestoreDiff.localOnlyAnnotatedRepoCount,
                        ai: gistSync.pendingRestoreDiff.localOnlyAiAnalyzedRepoCount,
                        categories: gistSync.pendingRestoreDiff.localOnlyCustomCategoryCount,
                      })}
                    </p>
                    {gistSync.pendingRestoreDiff.localOnlyReleaseSubscriptionCount > 0 && (
                      <p className="mt-1 font-medium text-destructive">
                        {t('settings:gistSync.compare-row-subscriptions')}:{' '}
                        {gistSync.pendingRestoreDiff.localOnlyReleaseSubscriptionCount}
                      </p>
                    )}
                  </SettingsNotice>
                )}

              <SettingsNotice tone="neutral" icon={<MinusCircle />} live={false}>
                <p className="font-medium text-foreground">
                  {t('settings:gistSync.restore-dialog-excluded-title')}
                </p>
                <p className="mt-0.5 text-secondary">
                  {t('settings:gistSync.restore-dialog-excluded-desc')}
                </p>
                <p className="mt-1 text-xs text-tertiary">
                  {gistSync.pendingInspection.summary.includeKeysInBackup
                    ? t('settings:backupPanel.snapshot-keys-included')
                    : t('settings:backupPanel.snapshot-keys-masked')}
                </p>
              </SettingsNotice>

              <div className="flex items-center justify-between gap-3 rounded-lg border border-subtle px-3 py-1.5">
                <div className="min-w-0">
                  <p className="text-label-sm font-medium text-foreground">
                    {t('settings:backupPanel.keep-current-webdav-label')}
                  </p>
                  <p className="text-xs text-secondary">
                    {t('settings:backupPanel.keep-current-webdav-hint')}
                  </p>
                </div>
                <Switch
                  checked={keepCurrentWebDAVOnGistRestore}
                  onCheckedChange={setKeepCurrentWebDAVOnGistRestore}
                  aria-label={t('settings:backupPanel.keep-current-webdav-label')}
                />
              </div>
            </div>
          )}

          <DialogFooter className="shrink-0">
            <Button
              type="button"
              variant="outline"
              onClick={gistSync.cancelPull}
              disabled={gistSync.isRestoring}
            >
              {t('settings:gistSync.cancel')}
            </Button>
            <Button
              type="button"
              variant={gistRestoreMode === 'replace' ? 'danger-solid' : 'primary'}
              onClick={() =>
                void gistSync.confirmRestore({
                  keepCurrentWebDAV: keepCurrentWebDAVOnGistRestore,
                  mode: gistRestoreMode,
                })
              }
              disabled={gistSync.isRestoring}
              aria-busy={gistSync.isRestoring}
            >
              {gistSync.isRestoring ? (
                <RefreshCw className="size-4 animate-spin" />
              ) : (
                <Download className="size-4" />
              )}
              <span>
                {gistSync.isRestoring
                  ? t('backupPanel.restoring')
                  : gistRestoreMode === 'merge'
                    ? t('settings:gistSync.restore-dialog-confirm-merge')
                    : t('settings:gistSync.restore-dialog-confirm-replace')}
              </span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {(() => {
        const conflictActionInFlight =
          gistSync.conflictActionInFlight ?? (gistSync.isResolvingConflict ? 'merge' : null);
        const isConflictLocked = Boolean(conflictActionInFlight) || gistSync.isResolvingConflict;
        const isForceOverwriting = conflictActionInFlight === 'force-overwrite';
        const isPrimaryConflictBusy =
          conflictActionInFlight === 'merge' || conflictActionInFlight === 'pull';
        const isRemoteEncrypted = Boolean(gistSync.pendingConflict?.remoteEncrypted);
        const needsPassphraseInput = Boolean(
          isRemoteEncrypted || gistSync.config.encryptionEnabled,
        );

        return (
          <Dialog
            open={Boolean(gistSync.pendingConflict)}
            onOpenChange={(open) => {
              if (!open && !isConflictLocked) {
                gistSync.cancelConflict();
              }
            }}
          >
            <DialogContent
              className="flex max-h-[85vh] max-w-xl flex-col gap-3 overflow-hidden"
              showClose={!isConflictLocked}
              data-testid="gist-conflict-dialog"
            >
              <DialogHeader className="shrink-0">
                <div className="flex items-start gap-3">
                  <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent-tint text-accent-text">
                    <GitMerge className="size-5" />
                  </span>
                  <div className="min-w-0">
                    <DialogTitle>{t('settings:gistSync.conflict-dialog-title')}</DialogTitle>
                    <DialogDescription className="mt-1">
                      {t('settings:gistSync.conflict-dialog-desc', {
                        remoteTime: (() => {
                          const d = parseValidDate(gistSync.pendingConflict?.remoteUpdatedAt);
                          return d
                            ? formatDate(d, language, { dateStyle: 'medium', timeStyle: 'short' })
                            : (gistSync.pendingConflict?.remoteUpdatedAt ?? '');
                        })(),
                      })}
                    </DialogDescription>
                  </div>
                </div>
              </DialogHeader>

              {gistSync.pendingConflict && (
                <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
                  <div className="overflow-hidden rounded-lg border border-subtle bg-sunken/60">
                    <table className="w-full border-collapse text-left text-label-sm">
                      <thead>
                        <tr className="border-b border-subtle bg-sunken text-xs text-secondary">
                          <th className="px-3.5 py-2 font-medium">
                            {t('settings:gistSync.compare-col-type')}
                          </th>
                          <th className="px-3.5 py-2 text-right font-medium">
                            {t('settings:gistSync.compare-col-local')}
                          </th>
                          <th className="px-3.5 py-2 text-right font-medium">
                            {t('settings:gistSync.compare-col-remote')}
                          </th>
                          <th className="px-3.5 py-2 text-right font-medium">
                            {t('settings:gistSync.compare-col-local-only')}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-subtle tabular-nums">
                        <tr>
                          <td className="px-3.5 py-2 font-medium text-foreground">
                            {t('settings:gistSync.compare-row-categories')}
                          </td>
                          <td className="px-3.5 py-2 text-right text-foreground">
                            {gistSync.localStats.customCategoryCount}
                          </td>
                          <td className="px-3.5 py-2 text-right text-secondary">
                            {gistSync.pendingConflict.remoteSummary.customCategoryCount ?? '—'}
                          </td>
                          <td className="px-3.5 py-2 text-right font-medium text-accent-text">
                            {gistSync.pendingConflict.diff
                              ? gistSync.pendingConflict.diff.localOnlyCustomCategoryCount > 0
                                ? `+${gistSync.pendingConflict.diff.localOnlyCustomCategoryCount}`
                                : '0'
                              : '—'}
                          </td>
                        </tr>
                        <tr>
                          <td className="px-3.5 py-2 font-medium text-foreground">
                            {t('settings:gistSync.compare-row-subscriptions')}
                          </td>
                          <td className="px-3.5 py-2 text-right text-foreground">
                            {gistSync.localStats.releaseSubscriptionCount}
                          </td>
                          <td className="px-3.5 py-2 text-right text-secondary">
                            {gistSync.pendingConflict.remoteSummary.releaseSubscriptionCount ?? '—'}
                          </td>
                          <td className="px-3.5 py-2 text-right font-medium text-accent-text">
                            {gistSync.pendingConflict.diff
                              ? gistSync.pendingConflict.diff.localOnlyReleaseSubscriptionCount > 0
                                ? `+${gistSync.pendingConflict.diff.localOnlyReleaseSubscriptionCount}`
                                : '0'
                              : '—'}
                          </td>
                        </tr>
                        <tr>
                          <td className="px-3.5 py-2 font-medium text-foreground">
                            {t('settings:gistSync.compare-row-annotations')}
                          </td>
                          <td className="px-3.5 py-2 text-right text-foreground">
                            {gistSync.localStats.annotatedRepoCount}
                          </td>
                          <td className="px-3.5 py-2 text-right text-secondary">
                            {gistSync.pendingConflict.remoteSummary.annotatedRepoCount}
                          </td>
                          <td className="px-3.5 py-2 text-right font-medium text-accent-text">
                            {gistSync.pendingConflict.diff
                              ? gistSync.pendingConflict.diff.localOnlyAnnotatedRepoCount > 0
                                ? `+${gistSync.pendingConflict.diff.localOnlyAnnotatedRepoCount}`
                                : '0'
                              : '—'}
                          </td>
                        </tr>
                        <tr>
                          <td className="px-3.5 py-2 font-medium text-foreground">
                            {t('settings:gistSync.compare-row-ai')}
                          </td>
                          <td className="px-3.5 py-2 text-right text-foreground">
                            {gistSync.localStats.aiAnalyzedRepoCount}
                          </td>
                          <td className="px-3.5 py-2 text-right text-secondary">
                            {gistSync.pendingConflict.remoteSummary.aiAnalyzedRepoCount}
                          </td>
                          <td className="px-3.5 py-2 text-right font-medium text-accent-text">
                            {gistSync.pendingConflict.diff
                              ? gistSync.pendingConflict.diff.localOnlyAiAnalyzedRepoCount > 0
                                ? `+${gistSync.pendingConflict.diff.localOnlyAiAnalyzedRepoCount}`
                                : '0'
                              : '—'}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>

                  <div
                    className="space-y-2.5"
                    role="radiogroup"
                    aria-label={t('settings:gistSync.conflict-dialog-title')}
                  >
                    <label
                      className={`flex items-start gap-3 rounded-lg border p-3.5 transition-colors ${
                        isConflictLocked ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'
                      } ${
                        conflictAction === 'merge-push'
                          ? 'border-accent-solid bg-accent-tint/40 ring-1 ring-accent-solid/40'
                          : 'border-subtle bg-raised hover:bg-sunken/50'
                      }`}
                    >
                      <input
                        type="radio"
                        name="gist_conflict_action"
                        value="merge-push"
                        checked={conflictAction === 'merge-push'}
                        onChange={() => setConflictAction('merge-push')}
                        disabled={isConflictLocked}
                        className="mt-1 accent-accent-solid"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="text-label-sm font-semibold text-foreground">
                          {t('settings:gistSync.conflict-option-merge-push-title')}
                        </div>
                        <p className="mt-0.5 text-xs text-secondary">
                          {gistSync.pendingConflict.diff
                            ? t('settings:gistSync.conflict-option-merge-push-desc-with-diff', {
                                annotations:
                                  gistSync.pendingConflict.diff.localOnlyAnnotatedRepoCount,
                                ai: gistSync.pendingConflict.diff.localOnlyAiAnalyzedRepoCount,
                              })
                            : t('settings:gistSync.conflict-option-merge-push-desc')}
                        </p>
                      </div>
                    </label>

                    <label
                      className={`flex items-start gap-3 rounded-lg border p-3.5 transition-colors ${
                        isConflictLocked ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'
                      } ${
                        conflictAction === 'pull-restore'
                          ? 'border-accent-solid bg-accent-tint/40 ring-1 ring-accent-solid/40'
                          : 'border-subtle bg-raised hover:bg-sunken/50'
                      }`}
                    >
                      <input
                        type="radio"
                        name="gist_conflict_action"
                        value="pull-restore"
                        checked={conflictAction === 'pull-restore'}
                        onChange={() => setConflictAction('pull-restore')}
                        disabled={isConflictLocked}
                        className="mt-1 accent-accent-solid"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="text-label-sm font-semibold text-foreground">
                          {t('settings:gistSync.conflict-option-pull-restore-title')}
                        </div>
                        <p className="mt-0.5 text-xs text-secondary">
                          {t('settings:gistSync.conflict-option-pull-restore-desc')}
                        </p>
                      </div>
                    </label>
                  </div>

                  {needsPassphraseInput && (
                    <div className="flex items-center justify-between gap-3 rounded-lg border border-accent-solid/30 bg-accent-tint/30 p-3">
                      <div className="flex items-start gap-2 text-xs text-foreground">
                        <Lock className="mt-0.5 size-4 shrink-0 text-accent-text" />
                        <span>
                          {isRemoteEncrypted
                            ? t('settings:gistSync.conflict-remote-encrypted-hint')
                            : conflictAction === 'pull-restore' && !isForceOverwriting
                              ? t('settings:gistSync.conflict-local-encrypted-pull-hint')
                              : t('settings:gistSync.conflict-local-encrypted-hint')}
                        </span>
                      </div>
                      <PasswordInput
                        value={gistSync.passphrase}
                        onChange={(event) => gistSync.setPassphrase(event.target.value)}
                        placeholder={
                          isRemoteEncrypted
                            ? t('settings:gistSync.decryption-passphrase-placeholder')
                            : t('settings:gistSync.passphrase-placeholder')
                        }
                        aria-label={
                          isRemoteEncrypted
                            ? t('settings:gistSync.decryption-passphrase-placeholder')
                            : t('settings:gistSync.passphrase-placeholder')
                        }
                        disabled={isConflictLocked}
                        className="w-48 shrink-0"
                      />
                    </div>
                  )}

                  {gistSync.lastError && (
                    <SettingsNotice
                      tone="destructive"
                      icon={<CircleAlert />}
                      role="alert"
                      data-testid="gist-conflict-error-notice"
                    >
                      <p className="text-foreground">{gistSync.lastError}</p>
                    </SettingsNotice>
                  )}
                </div>
              )}

              <DialogFooter className="flex shrink-0 items-center justify-between sm:justify-between">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => void gistSync.resolveConflictForceOverwrite()}
                  disabled={isConflictLocked}
                  aria-busy={isForceOverwriting}
                  className="text-destructive hover:bg-destructive-tint hover:text-destructive"
                >
                  {isForceOverwriting && <RefreshCw className="size-4 animate-spin" />}
                  <span>{t('settings:gistSync.conflict-force-overwrite-button')}</span>
                </Button>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={gistSync.cancelConflict}
                    disabled={isConflictLocked}
                  >
                    {t('settings:gistSync.cancel')}
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    onClick={() => {
                      const effectivePass = gistSync.passphrase.trim() || undefined;
                      if (conflictAction === 'merge-push') {
                        void gistSync.resolveConflictMergeAndPush(effectivePass);
                      } else {
                        void gistSync.resolveConflictPullRestore(effectivePass);
                      }
                    }}
                    disabled={isConflictLocked}
                    aria-busy={isPrimaryConflictBusy}
                  >
                    {isPrimaryConflictBusy ? (
                      <RefreshCw className="size-4 animate-spin" />
                    ) : (
                      <GitMerge className="size-4" />
                    )}
                    <span>
                      {conflictAction === 'merge-push'
                        ? t('settings:gistSync.conflict-confirm-merge-push')
                        : t('settings:gistSync.conflict-confirm-pull-restore')}
                    </span>
                  </Button>
                </div>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        );
      })()}

      <BackupSnapshotPickerModal
        open={pickerOpen}
        snapshots={snapshots}
        selectedFilename={selectedFilename}
        language={language}
        isRestoring={isRestoring}
        t={t}
        onSelectFilename={setSelectedFilename}
        onOpenChange={setPickerOpen}
        onInspectSnapshot={inspectSnapshot}
        onConfirmRestore={handleConfirmRestore}
        onCloseAutoFocus={(event) => {
          if (skipFocusReturnRef.current) {
            skipFocusReturnRef.current = false;
            return;
          }
          event.preventDefault();
          restoreTriggerRef.current?.focus();
        }}
      />
    </SettingsPageStack>
  );
};

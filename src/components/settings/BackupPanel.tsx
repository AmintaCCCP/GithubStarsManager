import { TranslateFn } from '../../i18n/useT';
import { formatDate, parseValidDate } from '../../i18n/format';
import { Button } from '../ui/button';
import React, { useEffect, useRef, useState } from 'react';
import { Download, Upload, RefreshCw, CircleAlert, Clock } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { IncludeKeysToggle } from './IncludeKeysToggle';
import { BackupSnapshotPickerModal } from './BackupSnapshotPickerModal';
import { useBackupActions } from '../../features/settings/hooks/useBackupActions';
import {
  hasMaskedSecrets,
  useDataManagementActions,
} from '../../features/settings/hooks/useDataManagementActions';
import { DataBackupSubPanel } from './data-management/DataBackupSubPanel';
import type { BackupSnapshot } from '../../features/settings/application/backupSnapshots';
import type { AtomicRestoreOptions } from '../../features/settings/application/workspaceBackup';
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
  const dataActions = useDataManagementActions(t);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [snapshots, setSnapshots] = useState<BackupSnapshot[]>([]);
  const [selectedFilename, setSelectedFilename] = useState('');
  const restoreTriggerRef = useRef<HTMLButtonElement | null>(null);
  const skipFocusReturnRef = useRef(false);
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

  const restoreBusy = isLoadingSnapshots || isRestoring;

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
          <ul className="space-y-1 text-label-sm text-secondary">
            <li>• {t('backupPanel.github-stars-repository-list')}</li>
            <li>• {t('backupPanel.release-information')}</li>
            <li>• {t('backupPanel.custom-categories')}</li>
            <li>• {t('backupPanel.ai-service-configurations')}</li>
            <li>• {t('backupPanel.webdav-configurations')}</li>
            <li>• {t('backupPanel.release-subscriptions-sources-read-state')}</li>
            <li>• {t('settings:backupPanel.backup-includes-workspace-prefs')}</li>
            <li>• {t('settings:backupPanel.backup-includes-filters-and-channels')}</li>
          </ul>
        </SettingsCard>
      </SettingsSection>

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

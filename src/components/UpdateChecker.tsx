import { useT } from '../i18n/useT';
import React, { useState } from 'react';
import { CircleAlert, Download, FileText, RefreshCw } from 'lucide-react';
import {
  isUpdateCheckError,
  useUpdateActions,
  type UpdateCheckErrorCode,
  type VersionInfo,
} from '../features/settings/hooks/useUpdateActions';
import { useAppStore } from '../store/useAppStore';
import { useShallow } from 'zustand/react/shallow';
import { useDialog } from '../hooks/useDialog';
import { cn } from '../lib/utils';
import { Button } from './ui/button';

const UPDATE_DETAILS_MODAL_EVENT = 'gsm:update-details-modal';

function openUpdateDetailsModal(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(UPDATE_DETAILS_MODAL_EVENT, { detail: { open: true } }));
}

interface UpdateCheckerProps {
  onUpdateAvailable?: (version: VersionInfo) => void;
  renderRow?: (trigger: React.ReactNode) => React.ReactNode;
}

const ERROR_MESSAGE_KEY_BY_CODE: Record<UpdateCheckErrorCode, string> = {
  NETWORK_ERROR: 'updateChecker.error-network',
  HTTP_ERROR: 'updateChecker.error-http',
  PARSE_ERROR: 'updateChecker.error-parse',
};

export const UpdateChecker: React.FC<UpdateCheckerProps> = ({ onUpdateAvailable, renderRow }) => {
  const { updateNotification, updatePromptDismissedVersion, setUpdateNotification } = useAppStore(
    useShallow((state) => ({
      updateNotification: state.updateNotification,
      updatePromptDismissedVersion: state.updatePromptDismissedVersion,
      setUpdateNotification: state.setUpdateNotification,
    })),
  );
  const { toast } = useDialog();
  const { checkForUpdates: checkForUpdatesRemote } = useUpdateActions();
  const [isChecking, setIsChecking] = useState(false);
  const [errorCode, setErrorCode] = useState<UpdateCheckErrorCode | null>(null);

  const t = useT('app');

  const availableUpdate =
    updateNotification && updateNotification.version !== updatePromptDismissedVersion
      ? updateNotification
      : null;

  const checkForUpdates = async (silent = false) => {
    setIsChecking(true);
    setErrorCode(null);
    try {
      const result = await checkForUpdatesRemote();
      if (result.hasUpdate && result.latestVersion) {
        onUpdateAvailable?.(result.latestVersion);
        setUpdateNotification({
          version: result.latestVersion.number,
          releaseDate: result.latestVersion.releaseDate,
          changelog: result.latestVersion.changelog,
          downloadUrl: result.latestVersion.downloadUrl,
          dismissed: true,
        });
        openUpdateDetailsModal();
      } else if (!silent) {
        toast(t('updateChecker.you-are-already-using-the-latest-version'), 'info');
      }
    } catch (err) {
      const nextCode: UpdateCheckErrorCode = isUpdateCheckError(err) ? err.code : 'NETWORK_ERROR';
      setErrorCode(nextCode);
      console.error('Update check failed:', err);
    } finally {
      setIsChecking(false);
    }
  };

  const errorMessage = errorCode ? t(ERROR_MESSAGE_KEY_BY_CODE[errorCode]) : null;

  const triggerControls = availableUpdate ? (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <span className="inline-flex items-center rounded-md bg-accent-tint px-2 py-1 text-label-sm font-medium text-accent-text tabular-nums">
        {t('settings:updateChecker.new-version-badge', { version: availableUpdate.version })}
      </span>
      <Button type="button" variant="primary" size="md" onClick={openUpdateDetailsModal}>
        <FileText className="size-4" aria-hidden="true" />
        <span>{t('settings:updateChecker.view-update')}</span>
      </Button>
      <Button
        type="button"
        variant="outline"
        size="md"
        onClick={() => void checkForUpdates(false)}
        disabled={isChecking}
      >
        <RefreshCw className={cn('size-4', isChecking && 'animate-spin')} aria-hidden="true" />
        <span>
          {isChecking ? t('updateChecker.checking') : t('settings:updateChecker.recheck')}
        </span>
      </Button>
    </div>
  ) : (
    <Button
      type="button"
      variant="outline"
      size="md"
      onClick={() => void checkForUpdates(false)}
      disabled={isChecking}
    >
      {isChecking ? (
        <RefreshCw className="size-4 animate-spin" aria-hidden="true" />
      ) : (
        <Download className="size-4" aria-hidden="true" />
      )}
      <span>{isChecking ? t('updateChecker.checking') : t('updateChecker.check-for-updates')}</span>
    </Button>
  );

  const errorBanner = errorMessage ? (
    <div
      role="alert"
      className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive-tint px-3 py-2 text-label-sm text-foreground"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <CircleAlert aria-hidden="true" className="size-4 shrink-0 text-destructive" />
        <p className="min-w-0 leading-[18px]">{errorMessage}</p>
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => void checkForUpdates(false)}
        disabled={isChecking}
        className="h-7 shrink-0 gap-1.5 border-destructive/30 bg-transparent px-2.5 text-label-sm hover:bg-destructive/10"
      >
        <RefreshCw aria-hidden="true" className={cn('size-3', isChecking && 'animate-spin')} />
        <span>{t('updateChecker.retry')}</span>
      </Button>
    </div>
  ) : null;

  return (
    <>
      {renderRow ? (
        <>
          {renderRow(triggerControls)}
          {errorBanner && (
            <>
              <div className="h-px bg-separator" />
              <div className="px-3.5 py-3">{errorBanner}</div>
            </>
          )}
        </>
      ) : (
        <div className="flex flex-col items-end gap-2">
          {triggerControls}
          {errorBanner}
        </div>
      )}
    </>
  );
};

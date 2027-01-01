import { getIntlLocale } from '../i18n/format';
import { useT } from '../i18n/useT';
import { Calendar, Download, FileText, Package, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { useShallow } from 'zustand/react/shallow';
import { useUpdateActions } from '../features/settings/hooks/useUpdateActions';
import { Button } from './ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip';

const UPDATE_DETAILS_MODAL_EVENT = 'gsm:update-details-modal';

function dispatchUpdateDetailsModal(open: boolean): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(UPDATE_DETAILS_MODAL_EVENT, { detail: { open } }));
}

export const UpdateNotificationBanner: React.FC = () => {
  const {
    updateNotification,
    updatePromptDismissedVersion,
    dismissUpdateNotification,
    setUpdatePromptDismissedVersion,
    language,
  } = useAppStore(
    useShallow((state) => ({
      updateNotification: state.updateNotification,
      updatePromptDismissedVersion: state.updatePromptDismissedVersion,
      dismissUpdateNotification: state.dismissUpdateNotification,
      setUpdatePromptDismissedVersion: state.setUpdatePromptDismissedVersion,
      language: state.language,
    })),
  );
  const t = useT('app');
  const { openDownloadUrl } = useUpdateActions();

  if (
    !updateNotification ||
    updateNotification.dismissed ||
    updateNotification.version === updatePromptDismissedVersion
  ) {
    return null;
  }

  const handleViewChangelog = () => {
    dispatchUpdateDetailsModal(true);
  };

  const handleDownload = () => {
    openDownloadUrl(updateNotification.downloadUrl);
    dismissUpdateNotification();
    dispatchUpdateDetailsModal(false);
  };

  const handleDontRemind = () => {
    setUpdatePromptDismissedVersion(updateNotification.version);
    dismissUpdateNotification();
    dispatchUpdateDetailsModal(false);
  };

  const formatDate = (dateString: string) => {
    try {
      return new Date(dateString).toLocaleDateString(getIntlLocale(language));
    } catch {
      return dateString;
    }
  };

  return (
    <div
      className="border-b border-subtle bg-paper px-4 py-2"
      data-testid="update-notification-banner"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex size-7 shrink-0 items-center justify-center rounded-md bg-accent-tint text-accent-text">
            <Package className="size-4" aria-hidden="true" />
          </div>
          <div className="flex min-w-0 items-baseline gap-x-2.5">
            <h4 className="truncate text-label font-medium text-foreground">
              {t('updateNotificationBanner.new-version-available')} v{updateNotification.version}
            </h4>
            <div className="flex shrink-0 items-center gap-1 text-label-sm text-tertiary tabular-nums">
              <Calendar className="size-3 shrink-0" aria-hidden="true" />
              <span>{formatDate(updateNotification.releaseDate)}</span>
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button type="button" variant="outline" size="sm" onClick={handleViewChangelog}>
            <FileText className="size-3.5" aria-hidden="true" />
            <span>{t('settings:updateNotification.view-changelog')}</span>
          </Button>
          <Button type="button" variant="primary" size="sm" onClick={handleDownload}>
            <Download className="size-3.5" aria-hidden="true" />
            <span>{t('updateNotificationBanner.download')}</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleDontRemind}
            className="text-secondary hover:text-foreground"
          >
            <span>{t('updateChecker.dont-remind-again')}</span>
          </Button>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={dismissUpdateNotification}
                aria-label={t('updateNotificationBanner.close')}
                className="text-secondary hover:text-foreground"
              >
                <X className="size-3.5" aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t('updateNotificationBanner.close')}</TooltipContent>
          </Tooltip>
        </div>
      </div>
    </div>
  );
};

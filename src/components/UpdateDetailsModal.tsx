import React, { useEffect, useState } from 'react';
import { Calendar, ExternalLink, Package } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { getIntlLocale } from '../i18n/format';
import { useT } from '../i18n/useT';
import { useAppStore } from '../store/useAppStore';
import { useUpdateActions } from '../features/settings/hooks/useUpdateActions';
import { useScrollbarFlash } from '../hooks/useScrollbarFlash';
import { cn } from '../lib/utils';
import { Button } from './ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from './ui/dialog';

const UPDATE_DETAILS_MODAL_EVENT = 'gsm:update-details-modal';

interface UpdateDetailsModalEventDetail {
  open: boolean;
}

export const UpdateDetailsModal: React.FC = () => {
  const {
    updateNotification,
    language,
    dismissUpdateNotification,
    setUpdatePromptDismissedVersion,
  } = useAppStore(
    useShallow((state) => ({
      updateNotification: state.updateNotification,
      language: state.language,
      dismissUpdateNotification: state.dismissUpdateNotification,
      setUpdatePromptDismissedVersion: state.setUpdatePromptDismissedVersion,
    })),
  );
  const { openDownloadUrl } = useUpdateActions();
  const t = useT('app');
  const [open, setOpen] = useState(false);

  const isOpen = open && Boolean(updateNotification);
  const { isScrolling: isChangelogScrolling, handleScroll: handleChangelogScroll } =
    useScrollbarFlash(isOpen);

  useEffect(() => {
    const handleToggle = (event: Event) => {
      const detail = (event as CustomEvent<UpdateDetailsModalEventDetail>).detail;
      setOpen(Boolean(detail?.open));
    };
    window.addEventListener(UPDATE_DETAILS_MODAL_EVENT, handleToggle);
    return () => {
      window.removeEventListener(UPDATE_DETAILS_MODAL_EVENT, handleToggle);
    };
  }, []);

  const handleDownload = () => {
    if (updateNotification?.downloadUrl) {
      openDownloadUrl(updateNotification.downloadUrl);
    }
    dismissUpdateNotification();
    setOpen(false);
  };

  const handleDontRemind = () => {
    if (updateNotification) {
      setUpdatePromptDismissedVersion(updateNotification.version);
      dismissUpdateNotification();
    }
    setOpen(false);
  };

  const formatDate = (dateString: string) => {
    try {
      return new Date(dateString).toLocaleDateString(getIntlLocale(language));
    } catch {
      return dateString;
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={setOpen}>
      <DialogContent
        className="flex max-h-[85vh] max-w-2xl flex-col gap-0 overflow-hidden p-0"
        closeLabel={t('updateChecker.close')}
        data-testid="update-details-modal"
      >
        <DialogHeader className="shrink-0 space-y-2.5 border-b border-subtle px-6 py-5 pr-12">
          <div className="flex items-center gap-3">
            <div className="flex size-10 items-center justify-center rounded-lg bg-accent-tint text-accent-text">
              <Package className="size-5" aria-hidden="true" />
            </div>
            <div>
              <DialogTitle>{t('updateChecker.new-version-available')}</DialogTitle>
              <DialogDescription className="tabular-nums">
                v{updateNotification?.version}
              </DialogDescription>
            </div>
          </div>
          {updateNotification && (
            <div className="flex items-center gap-2 text-label-sm text-secondary">
              <Calendar className="size-3.5 text-tertiary" aria-hidden="true" />
              <span>
                {t('updateChecker.release-date')} {formatDate(updateNotification.releaseDate)}
              </span>
            </div>
          )}
        </DialogHeader>
        {updateNotification && (
          <div
            className={cn(
              'min-h-0 flex-1 overflow-y-auto px-6 py-5 scrollbar-on-scroll',
              isChangelogScrolling && 'scrolling',
            )}
            onScroll={handleChangelogScroll}
            tabIndex={0}
            role="region"
            aria-label={t('updateChecker.what-s-new')}
          >
            <h4 className="mb-2.5 text-label font-medium text-foreground">
              {t('updateChecker.what-s-new')}
            </h4>
            <ul className="space-y-1.5">
              {updateNotification.changelog.map((item, index) => (
                <li key={index} className="flex items-start gap-2.5 text-label text-secondary">
                  <span className="mt-2 size-1.5 shrink-0 rounded-full bg-accent-solid" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <DialogFooter className="shrink-0 border-t border-subtle px-6 py-3.5">
          <Button type="button" variant="ghost" onClick={handleDontRemind}>
            {t('updateChecker.dont-remind-again')}
          </Button>
          <Button type="button" variant="outline" onClick={() => setOpen(false)}>
            {t('updateChecker.later')}
          </Button>
          <Button type="button" variant="primary" onClick={handleDownload}>
            <ExternalLink className="size-4" aria-hidden="true" />
            <span>{t('updateChecker.download-now')}</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

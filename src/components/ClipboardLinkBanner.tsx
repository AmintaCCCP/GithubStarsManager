import React from 'react';
import { ClipboardPaste, Code2, Crosshair, Rss, Star, X } from 'lucide-react';
import { useT } from '../i18n/useT';
import type { ActiveLinkBanner } from '../features/repositories/hooks/useDesktopDeepLink';
import { Button } from './ui/button';

export interface ClipboardLinkBannerProps {
  banner: ActiveLinkBanner | null;
  onStarRepo: (repositoryFullName: string, repoUrl: string) => void;
  onWatchRelease: (repositoryFullName: string, repoUrl: string) => void;
  onOpenRepo: (repositoryFullName: string, repoUrl: string) => void;
  onSaveSnippet: (gistUrl: string, gistId: string) => void;
  onDismiss: () => void;
}

/**
 * Non-intrusive top single-row action bar shown when a GitHub repository or
 * Gist link is detected from the clipboard on window focus (opt-in), or when
 * `open-repo` targets a repository not yet starred locally.
 */
export const ClipboardLinkBanner: React.FC<ClipboardLinkBannerProps> = ({
  banner,
  onStarRepo,
  onWatchRelease,
  onOpenRepo,
  onSaveSnippet,
  onDismiss,
}) => {
  const t = useT('app');

  if (!banner) {
    return null;
  }

  if (banner.mode === 'unstarred-repo') {
    return (
      <div
        role="status"
        aria-live="polite"
        data-testid="clipboard-link-banner"
        className="fixed top-14 left-1/2 z-40 w-[min(920px,calc(100vw-3rem))] -translate-x-1/2"
      >
        <div className="flex items-center justify-between gap-4 rounded-lg border border-default bg-sunken/95 px-4 py-2.5 shadow-elev-2 backdrop-blur-sm">
          <div className="flex min-w-0 items-center gap-2.5">
            <ClipboardPaste className="size-4 shrink-0 text-secondary" aria-hidden="true" />
            <p className="truncate text-label text-foreground">
              {t('clipboardBanner.unstarred-repo-prefix')}{' '}
              <span className="font-mono font-medium text-foreground">
                {banner.repositoryFullName}
              </span>
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => onStarRepo(banner.repositoryFullName, banner.repoUrl)}
            >
              <Star className="size-3.5" aria-hidden="true" />
              <span>{t('clipboardBanner.star-and-sync')}</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onWatchRelease(banner.repositoryFullName, banner.repoUrl)}
            >
              <Rss className="size-3.5" aria-hidden="true" />
              <span>{t('clipboardBanner.watch-release')}</span>
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={onDismiss}>
              <span>{t('clipboardBanner.ignore')}</span>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const { event } = banner;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="clipboard-link-banner"
      className="fixed top-14 left-1/2 z-40 w-[min(920px,calc(100vw-3rem))] -translate-x-1/2"
    >
      <div className="flex items-center justify-between gap-4 rounded-lg border border-default bg-sunken/95 px-4 py-2.5 shadow-elev-2 backdrop-blur-sm">
        <div className="flex min-w-0 items-center gap-2.5">
          <ClipboardPaste className="size-4 shrink-0 text-secondary" aria-hidden="true" />
          <p className="truncate text-label text-foreground">
            {event.kind === 'gist'
              ? t('clipboardBanner.detected-gist-prefix')
              : t('clipboardBanner.detected-repo-prefix')}{' '}
            <span className="font-mono font-medium text-foreground">{event.displayLabel}</span>
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {event.kind === 'repo' ? (
            <>
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={() => onStarRepo(event.repositoryFullName, event.repoUrl)}
              >
                <Star className="size-3.5" aria-hidden="true" />
                <span>{t('clipboardBanner.star-and-sync')}</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onWatchRelease(event.repositoryFullName, event.repoUrl)}
              >
                <Rss className="size-3.5" aria-hidden="true" />
                <span>{t('clipboardBanner.watch-release')}</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onOpenRepo(event.repositoryFullName, event.repoUrl)}
              >
                <Crosshair className="size-3.5" aria-hidden="true" />
                <span>{t('clipboardBanner.locate-repo')}</span>
              </Button>
            </>
          ) : (
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => onSaveSnippet(event.gistUrl, event.gistId)}
            >
              <Code2 className="size-3.5" aria-hidden="true" />
              <span>{t('clipboardBanner.save-as-snippet')}</span>
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onDismiss}
            aria-label={t('clipboardBanner.ignore-link')}
          >
            <span>{t('clipboardBanner.ignore')}</span>
            <X className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      </div>
    </div>
  );
};

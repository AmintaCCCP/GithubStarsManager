import React, { Suspense, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useT } from '../i18n/useT';
import { ErrorBoundary } from './ErrorBoundary';
import { LazyOverlayFallback } from './ui/lazy-overlay-fallback';
import { ClipboardLinkBanner } from './ClipboardLinkBanner';
import { useDesktopDeepLink } from '../features/repositories/hooks/useDesktopDeepLink';

const CLIPBOARD_BANNER_SLOT_ID = 'app-top-shell-clipboard-slot';

const LazyBatchStarImportDialog = React.lazy(() =>
  import('./BatchStarImportDialog').then((module) => ({ default: module.BatchStarImportDialog })),
);

const LazyQuickSnippetSaveDialog = React.lazy(() =>
  import('./QuickSnippetSaveDialog').then((module) => ({ default: module.QuickSnippetSaveDialog })),
);

interface DeepLinkHostProps {
  hasHydrated: boolean;
}

/**
 * Pure-view host mounting the desktop deep-link listener, the non-intrusive
 * clipboard link detection banner, and lazy dialogs for batch-star previews
 * and quick snippet saves.
 */
export function DeepLinkHost({ hasHydrated }: DeepLinkHostProps) {
  const t = useT('common');
  const {
    previewRequest,
    closePreview,
    snippetRequest,
    closeSnippet,
    fetchGistForSnippet,
    saveQuickSnippet,
    activeBanner,
    dismissBanner,
    handleBannerStarRepo,
    handleBannerWatchRelease,
    handleBannerOpenRepo,
    handleBannerSaveSnippet,
  } = useDesktopDeepLink({ hasHydrated });

  const [bannerSlot, setBannerSlot] = useState<HTMLElement | null>(() =>
    typeof document !== 'undefined' ? document.getElementById(CLIPBOARD_BANNER_SLOT_ID) : null,
  );

  useLayoutEffect(() => {
    if (typeof document === 'undefined') return;
    setBannerSlot(document.getElementById(CLIPBOARD_BANNER_SLOT_ID));
  }, [activeBanner, hasHydrated]);

  if (!previewRequest && !snippetRequest && !activeBanner) {
    return null;
  }

  const resolvedSlot =
    bannerSlot && bannerSlot.isConnected
      ? bannerSlot
      : typeof document !== 'undefined'
        ? document.getElementById(CLIPBOARD_BANNER_SLOT_ID)
        : null;
  const bannerNode = activeBanner ? (
    <ClipboardLinkBanner
      banner={activeBanner}
      onStarRepo={handleBannerStarRepo}
      onWatchRelease={handleBannerWatchRelease}
      onOpenRepo={handleBannerOpenRepo}
      onSaveSnippet={handleBannerSaveSnippet}
      onDismiss={dismissBanner}
    />
  ) : null;

  return (
    <>
      {bannerNode &&
        (resolvedSlot ? (
          createPortal(bannerNode, resolvedSlot)
        ) : (
          <div className="fixed inset-x-0 top-0 z-header" data-testid="clipboard-banner-fallback">
            {bannerNode}
          </div>
        ))}

      {previewRequest && (
        <ErrorBoundary>
          <Suspense
            fallback={
              <LazyOverlayFallback
                variant="dialog"
                title={t('overlayLoading.loading-batch-import')}
                onClose={closePreview}
              />
            }
          >
            <LazyBatchStarImportDialog
              isOpen
              initialText={previewRequest.text}
              autoPreview
              requestKey={previewRequest.id}
              onClose={closePreview}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {snippetRequest && (
        <ErrorBoundary>
          <Suspense
            fallback={
              <LazyOverlayFallback
                variant="dialog"
                title={t('overlayLoading.loading-quick-snippet')}
                onClose={closeSnippet}
              />
            }
          >
            <LazyQuickSnippetSaveDialog
              request={snippetRequest}
              onFetchGist={fetchGistForSnippet}
              onSave={saveQuickSnippet}
              onClose={closeSnippet}
            />
          </Suspense>
        </ErrorBoundary>
      )}
    </>
  );
}

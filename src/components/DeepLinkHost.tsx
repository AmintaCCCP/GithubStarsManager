import React, { Suspense } from 'react';
import { useT } from '../i18n/useT';
import { ErrorBoundary } from './ErrorBoundary';
import { LazyOverlayFallback } from './ui/lazy-overlay-fallback';
import { ClipboardLinkBanner } from './ClipboardLinkBanner';
import { useDesktopDeepLink } from '../features/repositories/hooks/useDesktopDeepLink';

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

  if (!previewRequest && !snippetRequest && !activeBanner) {
    return null;
  }

  return (
    <>
      <ClipboardLinkBanner
        banner={activeBanner}
        onStarRepo={handleBannerStarRepo}
        onWatchRelease={handleBannerWatchRelease}
        onOpenRepo={handleBannerOpenRepo}
        onSaveSnippet={handleBannerSaveSnippet}
        onDismiss={dismissBanner}
      />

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
                title={t('overlayLoading.loading-batch-import')}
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

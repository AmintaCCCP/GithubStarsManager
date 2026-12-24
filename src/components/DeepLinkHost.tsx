import React, { Suspense } from 'react';
import { useT } from '../i18n/useT';
import { ErrorBoundary } from './ErrorBoundary';
import { LazyOverlayFallback } from './ui/lazy-overlay-fallback';
import { useDesktopDeepLink } from '../features/repositories/hooks/useDesktopDeepLink';

const LazyBatchStarImportDialog = React.lazy(() =>
  import('./BatchStarImportDialog').then((module) => ({ default: module.BatchStarImportDialog })),
);

interface DeepLinkHostProps {
  hasHydrated: boolean;
}

/**
 * Pure-view host mounting the desktop deep-link listener and opening the
 * batch-star preview dialog when an external URL targets `star=false`.
 */
export function DeepLinkHost({ hasHydrated }: DeepLinkHostProps) {
  const t = useT('common');
  const { previewRequest, closePreview } = useDesktopDeepLink({ hasHydrated });

  if (!previewRequest) {
    return null;
  }

  return (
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
  );
}

import React, { Suspense } from 'react';
import { ErrorBoundary } from './ErrorBoundary';
import { useDesktopDeepLink } from '../features/repositories/hooks/useDesktopDeepLink';

const LazyBatchStarImportDialog = React.lazy(() =>
  import('./BatchStarImportDialog').then((module) => ({ default: module.BatchStarImportDialog }))
);

interface DeepLinkHostProps {
  hasHydrated: boolean;
}

/**
 * Pure-view host mounting the desktop deep-link listener and opening the
 * batch-star preview dialog when an external URL targets `star=false`.
 */
export function DeepLinkHost({ hasHydrated }: DeepLinkHostProps) {
  const { previewRequest, closePreview } = useDesktopDeepLink({ hasHydrated });

  if (!previewRequest) {
    return null;
  }

  return (
    <ErrorBoundary>
      <Suspense fallback={null}>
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

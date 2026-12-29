import React, { Suspense } from 'react';
import { ErrorBoundary } from './ErrorBoundary';
import { LazyOverlayFallback } from './ui/lazy-overlay-fallback';
import { useT } from '../i18n/useT';
import {
  closeAheadForkExplorer,
  useAheadForkExplorerSession,
} from '../features/repositories/hooks/aheadForkExplorerBus';

const LazyAheadForkExplorerModal = React.lazy(() =>
  import('./AheadForkExplorerModal').then((module) => ({
    default: module.AheadForkExplorerModal,
  })),
);

export const AheadForkExplorerHost: React.FC = () => {
  const { isOpen, repository } = useAheadForkExplorerSession();
  const t = useT('repositories');

  if (!isOpen || !repository) {
    return null;
  }

  return (
    <ErrorBoundary>
      <Suspense
        fallback={
          <LazyOverlayFallback
            variant="dialog"
            fullscreen
            title={t('aheadForkExplorer.modal-title')}
            onClose={closeAheadForkExplorer}
          />
        }
      >
        <LazyAheadForkExplorerModal
          isOpen={isOpen}
          repository={repository}
          onClose={closeAheadForkExplorer}
        />
      </Suspense>
    </ErrorBoundary>
  );
};

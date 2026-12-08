import { BatchStarImportDialog } from './BatchStarImportDialog';
import { useDesktopDeepLink } from '../features/repositories/hooks/useDesktopDeepLink';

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
    <BatchStarImportDialog
      isOpen
      initialText={previewRequest.text}
      autoPreview
      requestKey={previewRequest.id}
      onClose={closePreview}
    />
  );
}

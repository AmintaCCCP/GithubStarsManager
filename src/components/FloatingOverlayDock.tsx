import React from 'react';
import { useT } from '../i18n/useT';

interface FloatingOverlayDockProps {
  children: React.ReactNode;
  ariaLabel?: string;
}

/**
 * Shared bottom-right dock for persistent floating status overlays
 * (e.g. ListsPushIndicator, DebugModeIndicator).
 *
 * Stacks active overlays vertically at z-floating (below z-modal) and
 * shifts upward when BulkActionToolbar is visible via --app-bulk-toolbar-offset.
 */
export const FloatingOverlayDock: React.FC<FloatingOverlayDockProps> = ({
  children,
  ariaLabel,
}) => {
  const t = useT('common');
  return (
    <aside
      data-floating-overlay-dock="true"
      aria-label={ariaLabel ?? t('landmarks.floating-status-dock')}
      style={{ bottom: 'var(--app-overlay-dock-bottom)' }}
      className="pointer-events-none fixed right-4 z-floating flex max-w-[calc(100vw_-_2rem)] flex-col items-end gap-2 transition-[bottom] duration-base ease-out-snappy sm:right-(--app-overlay-right-inset)"
    >
      {children}
    </aside>
  );
};

export default FloatingOverlayDock;

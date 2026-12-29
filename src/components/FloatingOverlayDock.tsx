import React from 'react';

interface FloatingOverlayDockProps {
  children: React.ReactNode;
}

/**
 * Shared bottom-right dock for persistent floating status overlays
 * (e.g. ListsPushIndicator, DebugModeIndicator).
 *
 * Stacks active overlays vertically at z-floating (below z-modal) and
 * shifts upward when BulkActionToolbar is visible via --app-bulk-toolbar-offset.
 */
export const FloatingOverlayDock: React.FC<FloatingOverlayDockProps> = ({ children }) => {
  return (
    <aside
      data-floating-overlay-dock="true"
      style={{ bottom: 'var(--app-overlay-dock-bottom)' }}
      className="pointer-events-none fixed right-4 z-floating flex max-w-[calc(100vw_-_2rem)] flex-col items-end gap-2 transition-[bottom] duration-base ease-out-snappy sm:right-(--app-overlay-right-inset)"
    >
      {children}
    </aside>
  );
};

export default FloatingOverlayDock;

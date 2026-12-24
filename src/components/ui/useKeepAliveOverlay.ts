import * as React from 'react';
import { useKeepAliveViewActive } from '../../hooks/useKeepAliveViewActive';

export interface UseKeepAliveDismissibleOverlayOptions {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export interface UseKeepAliveDismissibleOverlayResult {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Manages controlled and uncontrolled open state for dismissible Radix overlays
 * (Popover, Select, DropdownMenu) inside keep-alive views.
 * Suspends the overlay while the view is inactive, resets uncontrolled state on
 * deactivation, and blocks attempts to open while inactive.
 */
export function useKeepAliveDismissibleOverlay({
  open,
  defaultOpen,
  onOpenChange,
}: UseKeepAliveDismissibleOverlayOptions): UseKeepAliveDismissibleOverlayResult {
  const isViewActive = useKeepAliveViewActive();
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen ?? false);
  const isControlled = open !== undefined;
  const currentOpen = isControlled ? open : uncontrolledOpen;
  const effectiveOpen = currentOpen && isViewActive;

  React.useEffect(() => {
    if (!isViewActive && !isControlled && uncontrolledOpen) {
      setUncontrolledOpen(false);
    }
  }, [isViewActive, isControlled, uncontrolledOpen]);

  const handleOpenChange = React.useCallback(
    (nextOpen: boolean) => {
      if (!isViewActive && nextOpen) return;
      if (!isControlled) {
        setUncontrolledOpen(nextOpen);
      }
      onOpenChange?.(nextOpen);
    },
    [isViewActive, isControlled, onOpenChange],
  );

  return { open: effectiveOpen, onOpenChange: handleOpenChange };
}

/**
 * Suspends a controlled modal overlay while its parent keep-alive view is inactive,
 * without mutating the caller's open state. Uncontrolled overlays (`open === undefined`)
 * are passed through unchanged.
 */
export function useKeepAliveOverlayOpen(open: boolean | undefined): boolean | undefined {
  const isViewActive = useKeepAliveViewActive();
  return open === undefined ? undefined : open && isViewActive;
}

/**
 * Wraps Radix `onCloseAutoFocus` so focus restoration is suppressed when an overlay
 * unmounts due to keep-alive view deactivation, while preserving normal focus restoration
 * and caller callbacks when the view is active.
 */
export function useKeepAliveCloseAutoFocus(
  onCloseAutoFocus?: (event: Event) => void,
): (event: Event) => void {
  const isViewActive = useKeepAliveViewActive();
  const isViewActiveRef = React.useRef(isViewActive);

  React.useLayoutEffect(() => {
    isViewActiveRef.current = isViewActive;
  }, [isViewActive]);

  return (event: Event) => {
    if (!isViewActiveRef.current) {
      event.preventDefault();
      return;
    }
    onCloseAutoFocus?.(event);
  };
}

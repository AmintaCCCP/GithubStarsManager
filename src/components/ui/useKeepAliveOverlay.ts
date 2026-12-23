import * as React from 'react';
import { useKeepAliveViewActive } from '../../hooks/useKeepAliveViewActive';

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

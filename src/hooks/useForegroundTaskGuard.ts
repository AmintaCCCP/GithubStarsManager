import { useEffect } from 'react';

interface WakeLockSentinelLike {
  readonly released: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: 'release', listener: () => void) => void;
  removeEventListener?: (type: 'release', listener: () => void) => void;
}

interface NavigatorWithWakeLock {
  wakeLock?: {
    request?: (type: 'screen') => Promise<WakeLockSentinelLike>;
  };
}

/**
 * Shared module-level ref-counted guard so overlapping foreground tasks
 * (e.g., discovery search + batch AI analysis) coordinate one `beforeunload`
 * listener, one `visibilitychange` listener, and one Screen Wake Lock sentinel.
 */
let activeGuardCount = 0;
let requesting = false;
let sentinel: WakeLockSentinelLike | null = null;
let listenersAttached = false;

const handleBeforeUnload = (event: BeforeUnloadEvent) => {
  event.preventDefault();
  event.returnValue = '';
};

const handleSentinelRelease = () => {
  sentinel = null;
};

const detachAndReleaseSentinel = () => {
  const current = sentinel;
  sentinel = null;
  if (!current) return;
  current.removeEventListener?.('release', handleSentinelRelease);
  if (!current.released) {
    void Promise.resolve(current.release()).catch(() => {
      // Ignore release errors when the browser has already dropped the lock.
    });
  }
};

const acquireWakeLock = async () => {
  if (activeGuardCount <= 0 || requesting || (sentinel && !sentinel.released)) return;
  const wakeLock =
    typeof navigator !== 'undefined'
      ? (navigator as unknown as NavigatorWithWakeLock).wakeLock
      : undefined;
  if (!wakeLock || typeof wakeLock.request !== 'function') return;

  requesting = true;
  try {
    const acquired = await wakeLock.request('screen');
    if (activeGuardCount <= 0) {
      if (acquired && !acquired.released) {
        void Promise.resolve(acquired.release()).catch(() => {
          // Ignore release errors after unmount/deactivation.
        });
      }
      return;
    }
    if (sentinel) {
      sentinel.removeEventListener?.('release', handleSentinelRelease);
    }
    sentinel = acquired;
    acquired.addEventListener?.('release', handleSentinelRelease);
  } catch {
    // Degrade silently on non-HTTPS LAN origins, Electron, hidden tabs, or unsupported browsers.
  } finally {
    requesting = false;
  }
};

const handleVisibilityChange = () => {
  if (activeGuardCount <= 0) return;
  if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
    void acquireWakeLock();
  }
};

export const retainForegroundGuard = (): (() => void) => {
  activeGuardCount += 1;
  if (activeGuardCount === 1) {
    if (!listenersAttached) {
      if (typeof window !== 'undefined') {
        window.addEventListener('beforeunload', handleBeforeUnload);
      }
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', handleVisibilityChange);
      }
      listenersAttached = true;
    }
    void acquireWakeLock();
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeGuardCount = Math.max(0, activeGuardCount - 1);
    if (activeGuardCount === 0) {
      if (listenersAttached) {
        if (typeof window !== 'undefined') {
          window.removeEventListener('beforeunload', handleBeforeUnload);
        }
        if (typeof document !== 'undefined') {
          document.removeEventListener('visibilitychange', handleVisibilityChange);
        }
        listenersAttached = false;
      }
      detachAndReleaseSentinel();
    }
  };
};

/**
 * Protects a long-running foreground browser task while `active` is true:
 * - Coordinates via a shared ref count so overlapping callers keep protections active
 *   until the last caller deactivates or unmounts.
 * - Attaches a `beforeunload` handler so closing or reloading prompts the user.
 * - Requests a Screen Wake Lock when supported, re-acquires it on
 *   `visibilitychange` back to `visible`, and releases it when the ref count drops to 0.
 * - Degrades silently when `navigator.wakeLock` is unavailable or rejected.
 */
export function useForegroundTaskGuard(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    return retainForegroundGuard();
  }, [active]);
}

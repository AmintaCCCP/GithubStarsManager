import { useSyncExternalStore } from 'react';

export type GitHubSyncSource = 'stars' | 'gists' | 'releases' | 'forks' | 'general';

export interface GitHubRateLimitWaitInfo {
  remaining: number;
  /** Epoch timestamp in milliseconds when the GitHub rate limit resets. */
  resetAt: number;
  source: GitHubSyncSource;
}

export interface GitHubStatusSnapshot {
  rateLimitWait: GitHubRateLimitWaitInfo | null;
  tokenExpired: boolean;
}

interface ActiveRateLimitWait extends GitHubRateLimitWaitInfo {
  id: number;
  onCancel: () => void;
}

const activeWaits = new Map<number, ActiveRateLimitWait>();
let nextWaitId = 1;
let tokenExpired = false;
let snapshot: GitHubStatusSnapshot = {
  rateLimitWait: null,
  tokenExpired: false,
};

const listeners = new Set<() => void>();

function selectActiveRateLimitWait(): GitHubRateLimitWaitInfo | null {
  let latest: ActiveRateLimitWait | null = null;
  for (const wait of activeWaits.values()) {
    if (!latest || wait.id > latest.id) {
      latest = wait;
    }
  }
  if (!latest) return null;
  return {
    remaining: latest.remaining,
    resetAt: latest.resetAt,
    source: latest.source,
  };
}

function emitChange(): void {
  const nextWait = selectActiveRateLimitWait();
  const prevWait = snapshot.rateLimitWait;
  const waitChanged =
    (prevWait === null) !== (nextWait === null) ||
    (prevWait !== null &&
      nextWait !== null &&
      (prevWait.remaining !== nextWait.remaining ||
        prevWait.resetAt !== nextWait.resetAt ||
        prevWait.source !== nextWait.source));
  const tokenChanged = snapshot.tokenExpired !== tokenExpired;
  if (!waitChanged && !tokenChanged) return;

  snapshot = {
    rateLimitWait: nextWait,
    tokenExpired,
  };
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): GitHubStatusSnapshot {
  return snapshot;
}

function beginRateLimitWait(params: {
  remaining: number;
  resetAt: number;
  source: GitHubSyncSource;
  onCancel: () => void;
}): number {
  const id = nextWaitId++;
  activeWaits.set(id, {
    id,
    remaining: params.remaining,
    resetAt: params.resetAt,
    source: params.source,
    onCancel: params.onCancel,
  });
  emitChange();
  return id;
}

function endRateLimitWait(waitId: number): void {
  if (!activeWaits.delete(waitId)) return;
  emitChange();
}

function cancelRateLimitWait(): void {
  if (activeWaits.size === 0) return;
  const cancels = Array.from(activeWaits.values()).map((wait) => wait.onCancel);
  activeWaits.clear();
  emitChange();
  for (const cancel of cancels) {
    try {
      cancel();
    } catch {
      // Ignore individual cancel errors so all active waits are aborted.
    }
  }
}

function reportTokenExpired(): void {
  if (tokenExpired) return;
  tokenExpired = true;
  emitChange();
}

function clearTokenExpired(): void {
  if (!tokenExpired) return;
  tokenExpired = false;
  emitChange();
}

function resetSession(): void {
  const cancels = Array.from(activeWaits.values()).map((wait) => wait.onCancel);
  const hadWaits = activeWaits.size > 0;
  const hadTokenExpired = tokenExpired;
  activeWaits.clear();
  tokenExpired = false;
  if (hadWaits || hadTokenExpired) {
    emitChange();
  }
  for (const cancel of cancels) {
    try {
      cancel();
    } catch {
      // Ignore individual cancel errors so all active waits are aborted.
    }
  }
}

function resetForTest(): void {
  activeWaits.clear();
  nextWaitId = 1;
  tokenExpired = false;
  snapshot = {
    rateLimitWait: null,
    tokenExpired: false,
  };
  for (const listener of listeners) {
    listener();
  }
}

export const githubStatusStore = {
  subscribe,
  getSnapshot,
  beginRateLimitWait,
  endRateLimitWait,
  cancelRateLimitWait,
  reportTokenExpired,
  clearTokenExpired,
  resetSession,
  resetForTest,
};

export function useGitHubStatus(): GitHubStatusSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

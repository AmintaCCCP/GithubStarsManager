export type PendingCommandActionType = 'sync-stars' | 'ai-analyze' | 'refresh-releases';

export interface PendingCommandAction {
  action: PendingCommandActionType;
  sessionIdentity: string;
  createdAt: number;
}

type PendingCommandListener = () => void;

let pendingAction: PendingCommandAction | null = null;
const listeners = new Set<PendingCommandListener>();

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function buildCommandSessionIdentity(
  user: { id?: number; login?: string } | null | undefined,
): string {
  if (!user) return 'anonymous';
  if (typeof user.id === 'number') return `user:${user.id}`;
  if (user.login) return `login:${user.login}`;
  return 'anonymous';
}

export function enqueuePendingCommandAction(
  action: PendingCommandActionType,
  sessionIdentity: string,
): void {
  pendingAction = {
    action,
    sessionIdentity,
    createdAt: Date.now(),
  };
  notifyListeners();
}

export function peekPendingCommandAction(): PendingCommandAction | null {
  return pendingAction;
}

/**
 * Consumes the pending command action if and only if it belongs to the current
 * authenticated account session. If the account session has changed, the stale
 * command is automatically discarded and `null` is returned.
 */
const PENDING_COMMAND_TTL_MS = 30_000;

export function consumePendingCommandAction(
  currentSessionIdentity: string,
  expectedAction?: PendingCommandActionType | readonly PendingCommandActionType[],
): PendingCommandActionType | null {
  if (!pendingAction) return null;

  if (
    pendingAction.sessionIdentity !== currentSessionIdentity ||
    Date.now() - pendingAction.createdAt > PENDING_COMMAND_TTL_MS
  ) {
    pendingAction = null;
    notifyListeners();
    return null;
  }

  if (expectedAction) {
    const matches = Array.isArray(expectedAction)
      ? expectedAction.includes(pendingAction.action)
      : pendingAction.action === expectedAction;
    if (!matches) {
      return null;
    }
  }

  const action = pendingAction.action;
  pendingAction = null;
  notifyListeners();
  return action;
}

export function clearPendingCommandAction(): void {
  if (!pendingAction) return;
  pendingAction = null;
  notifyListeners();
}

export function subscribePendingCommandAction(listener: PendingCommandListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

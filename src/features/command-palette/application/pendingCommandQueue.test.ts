import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildCommandSessionIdentity,
  clearPendingCommandAction,
  consumePendingCommandAction,
  enqueuePendingCommandAction,
  peekPendingCommandAction,
  subscribePendingCommandAction,
} from './pendingCommandQueue';

describe('pendingCommandQueue', () => {
  afterEach(() => {
    clearPendingCommandAction();
    vi.restoreAllMocks();
  });

  it('enqueues and consumes a matching session command exactly once', () => {
    const session = buildCommandSessionIdentity({ id: 1, login: 'alice' });
    const listener = vi.fn();
    const unsub = subscribePendingCommandAction(listener);

    enqueuePendingCommandAction('sync-stars', session);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(peekPendingCommandAction()?.action).toBe('sync-stars');

    const consumed = consumePendingCommandAction(session);
    expect(consumed).toBe('sync-stars');
    expect(consumePendingCommandAction(session)).toBeNull();
    unsub();
  });

  it('drops queued command when session identity changes (account switch isolation)', () => {
    const alice = buildCommandSessionIdentity({ id: 1, login: 'alice' });
    const bob = buildCommandSessionIdentity({ id: 2, login: 'bob' });

    enqueuePendingCommandAction('ai-analyze', alice);
    expect(consumePendingCommandAction(bob)).toBeNull();
    expect(peekPendingCommandAction()).toBeNull();
  });

  it('expires stale commands past TTL', () => {
    const session = buildCommandSessionIdentity({ id: 1, login: 'alice' });
    vi.spyOn(Date, 'now').mockReturnValueOnce(1_000).mockReturnValueOnce(120_000);

    enqueuePendingCommandAction('sync-stars', session);
    expect(consumePendingCommandAction(session)).toBeNull();
  });

  it('filters consumption by expectedAction list without dropping actions meant for another view', () => {
    const session = buildCommandSessionIdentity({ id: 1, login: 'alice' });
    enqueuePendingCommandAction('refresh-releases', session);

    expect(consumePendingCommandAction(session, ['sync-stars', 'ai-analyze'])).toBeNull();
    expect(peekPendingCommandAction()?.action).toBe('refresh-releases');

    expect(consumePendingCommandAction(session, 'refresh-releases')).toBe('refresh-releases');
    expect(peekPendingCommandAction()).toBeNull();
  });
});

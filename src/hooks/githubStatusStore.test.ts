import { afterEach, describe, expect, it, vi } from 'vitest';
import { githubStatusStore } from './githubStatusStore';

describe('githubStatusStore', () => {
  afterEach(() => {
    githubStatusStore.resetForTest();
  });

  it('tracks rate-limit wait state and invokes onCancel callback on cancelRateLimitWait', () => {
    const onCancel = vi.fn();
    githubStatusStore.beginRateLimitWait({
      source: 'gists',
      resetAt: Date.now() + 60_000,
      remaining: 0,
      onCancel,
    });

    const snapshot = githubStatusStore.getSnapshot();
    expect(snapshot.rateLimitWait).toMatchObject({
      source: 'gists',
      remaining: 0,
    });

    githubStatusStore.cancelRateLimitWait();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(githubStatusStore.getSnapshot().rateLimitWait).toBeNull();
  });

  it('ignores stale endRateLimitWait calls from superseded waits', () => {
    const firstId = githubStatusStore.beginRateLimitWait({
      source: 'stars',
      resetAt: Date.now() + 30_000,
      remaining: 0,
      onCancel: vi.fn(),
    });
    const secondId = githubStatusStore.beginRateLimitWait({
      source: 'releases',
      resetAt: Date.now() + 90_000,
      remaining: 0,
      onCancel: vi.fn(),
    });

    githubStatusStore.endRateLimitWait(firstId);
    expect(githubStatusStore.getSnapshot().rateLimitWait?.source).toBe('releases');

    githubStatusStore.endRateLimitWait(secondId);
    expect(githubStatusStore.getSnapshot().rateLimitWait).toBeNull();
  });

  it('tracks tokenExpired state and clears it on clearTokenExpired', () => {
    const listener = vi.fn();
    const unsubscribe = githubStatusStore.subscribe(listener);

    expect(githubStatusStore.getSnapshot().tokenExpired).toBe(false);
    githubStatusStore.reportTokenExpired();
    expect(githubStatusStore.getSnapshot().tokenExpired).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);

    // Idempotent second report should not emit redundant notifications
    githubStatusStore.reportTokenExpired();
    expect(listener).toHaveBeenCalledTimes(1);

    githubStatusStore.clearTokenExpired();
    expect(githubStatusStore.getSnapshot().tokenExpired).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
  });

  it('clears tokenExpired and cancels/clears active rate-limit waits on resetSession', () => {
    const onCancel = vi.fn();
    const listener = vi.fn();
    const unsubscribe = githubStatusStore.subscribe(listener);

    githubStatusStore.reportTokenExpired();
    githubStatusStore.beginRateLimitWait({
      source: 'stars',
      resetAt: Date.now() + 60_000,
      remaining: 0,
      onCancel,
    });
    listener.mockClear();

    githubStatusStore.resetSession();

    expect(githubStatusStore.getSnapshot().tokenExpired).toBe(false);
    expect(githubStatusStore.getSnapshot().rateLimitWait).toBeNull();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledTimes(1);

    // Calling again when clean is a no-op
    githubStatusStore.resetSession();
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
  });
});

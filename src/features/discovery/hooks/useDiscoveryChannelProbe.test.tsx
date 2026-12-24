import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useDiscoveryChannelProbe } from './useDiscoveryChannelProbe';
import { useTelegramProbe } from './useTelegramProbe';
import { useXTweetProbe } from './useXTweetProbe';
import { probeTelegramSource } from '../../../services/telegramService';
import { probeXTweetSource } from '../../../services/xTweetService';
import type { XTweetAuth } from '../../../types';

const mockGetState = vi.fn<() => { xTweetAuth: XTweetAuth | null }>(() => ({ xTweetAuth: null }));

vi.mock('../../../store/useAppStore', () => ({
  useAppStore: Object.assign(
    (selector?: (state: { language: string }) => unknown) =>
      selector ? selector({ language: 'en' }) : { language: 'en' },
    {
      getState: () => mockGetState(),
    },
  ),
}));

vi.mock('../../../services/telegramService', () => ({
  probeTelegramSource: vi.fn(),
}));

vi.mock('../../../services/xTweetService', () => ({
  probeXTweetSource: vi.fn(),
}));

describe('useDiscoveryChannelProbe', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('starts idle, tracks probing state, and formats a successful response', async () => {
    let resolveProbe!: (value: { ok: boolean; itemCount: number; repoCount: number }) => void;
    const runProbe = vi.fn(
      () =>
        new Promise<{ ok: boolean; itemCount: number; repoCount: number }>((resolve) => {
          resolveProbe = resolve;
        }),
    );

    const { result } = renderHook(() =>
      useDiscoveryChannelProbe({
        runProbe,
        formatSuccess: (items, repos) => `ok:${items}:${repos}`,
        formatFailure: (error) => `fail:${error}`,
      }),
    );

    expect(result.current.isProbing).toBe(false);
    expect(result.current.message).toBeNull();
    expect(result.current.probeOk).toBeNull();

    let probePromise!: Promise<void>;
    act(() => {
      probePromise = result.current.probe('my_channel');
    });
    expect(result.current.isProbing).toBe(true);

    await act(async () => {
      resolveProbe({ ok: true, itemCount: 12, repoCount: 4 });
      await probePromise;
    });

    expect(runProbe).toHaveBeenCalledWith('my_channel');
    expect(result.current.isProbing).toBe(false);
    expect(result.current.probeOk).toBe(true);
    expect(result.current.message).toBe('ok:12:4');
  });

  it('formats failure results including messages containing pipe characters without corruption', async () => {
    const { result } = renderHook(() =>
      useDiscoveryChannelProbe({
        runProbe: async () => ({ ok: false, error: 'HTTP 502 | Bad Gateway' }),
        formatSuccess: (items, repos) => `ok:${items}:${repos}`,
        formatFailure: (error) => `fail:${error}`,
      }),
    );

    await act(async () => {
      await result.current.probe('broken_channel');
    });

    expect(result.current.isProbing).toBe(false);
    expect(result.current.probeOk).toBe(false);
    expect(result.current.message).toBe('fail:HTTP 502 | Bad Gateway');
  });

  it('catches thrown exceptions and converts them to failure state', async () => {
    const { result } = renderHook(() =>
      useDiscoveryChannelProbe({
        runProbe: async () => {
          throw new Error('Network unreachable');
        },
        formatSuccess: (items, repos) => `ok:${items}:${repos}`,
        formatFailure: (error) => `fail:${error}`,
      }),
    );

    await act(async () => {
      await result.current.probe('offline');
    });

    expect(result.current.isProbing).toBe(false);
    expect(result.current.probeOk).toBe(false);
    expect(result.current.message).toBe('fail:Network unreachable');
  });
});

describe('useTelegramProbe and useXTweetProbe thin wrappers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('useTelegramProbe delegates to probeTelegramSource and formats localized success', async () => {
    vi.mocked(probeTelegramSource).mockResolvedValue({
      ok: true,
      messageCount: 15,
      repoCount: 3,
    });

    const { result } = renderHook(() => useTelegramProbe());
    await act(async () => {
      await result.current.probe('github_trending');
    });

    expect(probeTelegramSource).toHaveBeenCalledWith('github_trending');
    expect(result.current.probeOk).toBe(true);
    expect(result.current.message).toContain('15');
    expect(result.current.message).toContain('3');
  });

  it('useXTweetProbe reads xTweetAuth from store and formats localized failure on error', async () => {
    const auth = { authToken: 'tok', ct0: 'ct0' };
    mockGetState.mockReturnValue({ xTweetAuth: auth });
    vi.mocked(probeXTweetSource).mockResolvedValue({
      ok: false,
      error: 'Upstream 403',
    });

    const { result } = renderHook(() => useXTweetProbe());
    await act(async () => {
      await result.current.probe('octocat');
    });

    expect(probeXTweetSource).toHaveBeenCalledWith('octocat', undefined, auth);
    expect(result.current.probeOk).toBe(false);
    expect(result.current.message).toContain('Upstream 403');
  });
});

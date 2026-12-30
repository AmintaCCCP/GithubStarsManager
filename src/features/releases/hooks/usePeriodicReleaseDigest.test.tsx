import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Release } from '../../../types';
import type { ReleaseMonitorConfig } from '../../../types/releaseMonitor';

const mocks = vi.hoisted(() => ({
  useAppStore: vi.fn(),
  toast: vi.fn(),
  saveDigestConfig: vi.fn(),
  sendWebhookPayload: vi.fn(),
}));

vi.mock('../../../store/useAppStore', () => ({
  useAppStore: mocks.useAppStore,
}));

vi.mock('../../../hooks/useDialog', () => ({
  useDialog: () => ({ toast: mocks.toast }),
}));

vi.mock('../../../i18n/useT', () => ({
  useT: () => (key: string) => key,
}));

vi.mock('../../../services/releaseWebhookService', () => ({
  buildPeriodicDigestPayload: () => ({ repo: 'acme/demo', tag: '1 releases' }),
  isInQuietHours: () => false,
  sendWebhookPayload: (...args: unknown[]) => mocks.sendWebhookPayload(...args),
}));

vi.mock('../../../services/aiService', () => ({
  AIService: class {},
}));

vi.mock('../../../services/logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

const appendFailed = vi.hoisted(() => vi.fn().mockReturnValue({}));
vi.mock('../../../services/releaseMonitorStorage', () => ({
  appendFailedWebhookDeliveries: appendFailed,
}));

vi.mock('../application/periodicReleaseDigest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../application/periodicReleaseDigest')>();
  return {
    ...actual,
    savePeriodicDigestConfig: (...args: unknown[]) => {
      mocks.saveDigestConfig(...args);
      return (actual.savePeriodicDigestConfig as (...a: unknown[]) => unknown)(...args);
    },
  };
});

const { usePeriodicReleaseDigest } = await import('./usePeriodicReleaseDigest');

const makeRelease = (): Release => ({
  id: 1,
  tag_name: 'v1.0.0',
  name: 'v1.0.0',
  body: 'Bug fixes',
  published_at: new Date(Date.now() - 60_000).toISOString(),
  html_url: 'https://github.com/acme/demo/releases/tag/v1.0.0',
  assets: [],
  repository: { id: 1, full_name: 'acme/demo', name: 'demo' },
});

const makeMonitorConfig = (): ReleaseMonitorConfig => ({
  enabled: true,
  intervalMinutes: 30,
  aggregateSummary: true,
  desktopNotificationEnabled: false,
  quietHours: { enabled: false, start: '23:00', end: '07:00', webhookPolicy: 'skip' },
  webhooks: [],
  periodicDigest: {
    enabled: true,
    cadence: 'daily',
    time: '09:00',
    weekday: 1,
    includeUnreadOnly: false,
    deliverToWebhooks: false,
    deliverDesktopNotification: false,
  },
});

describe('usePeriodicReleaseDigest', () => {
  let storage: Map<string, string>;

  beforeEach(() => {
    vi.clearAllMocks();
    appendFailed.mockReturnValue({});
    mocks.sendWebhookPayload.mockResolvedValue({ ok: false, message: 'HTTP 500' });
    storage = new Map();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
      removeItem: (key: string) => {
        storage.delete(key);
      },
    });
    mocks.useAppStore.mockImplementation((selector?: (state: unknown) => unknown) => {
      const state = {
        user: { login: 'tester', id: 7 },
        language: 'en',
        aiConfigs: [],
        activeAIConfig: null,
      };
      return selector ? selector(state) : state;
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('persists a manual preview without touching the saved digest schedule config', async () => {
    const onSaveMonitorConfig = vi.fn();
    const monitorConfig = makeMonitorConfig();
    monitorConfig.periodicDigest = { ...monitorConfig.periodicDigest!, enabled: false };
    const { result } = renderHook(() =>
      usePeriodicReleaseDigest({
        releases: [makeRelease()],
        readReleases: new Set<number>(),
        monitorConfig,
        onSaveMonitorConfig,
        toast: mocks.toast,
      }),
    );

    let generated: unknown;
    await act(async () => {
      generated = await result.current.generateDigest({ deliverNotifications: false });
    });
    expect(generated).not.toBeNull();
    expect(mocks.saveDigestConfig).not.toHaveBeenCalled();
    expect(onSaveMonitorConfig).not.toHaveBeenCalled();
    expect(storage.has('gsm:release-periodic-digest-latest:v1:7')).toBe(true);
  });

  it('records failed webhook deliveries and keeps the latest digest in sync', async () => {
    const monitorConfig = makeMonitorConfig();
    monitorConfig.periodicDigest = { ...monitorConfig.periodicDigest!, enabled: false };
    monitorConfig.periodicDigest!.deliverToWebhooks = true;
    monitorConfig.webhooks = [
      {
        id: 'ch-fail',
        name: 'Fail channel',
        enabled: true,
        template: 'generic',
        url: 'https://example.com/hook',
        method: 'POST',
      },
    ];
    const onSaveMonitorConfig = vi.fn();
    const { result, rerender } = renderHook(
      ({ config }: { config: ReleaseMonitorConfig }) =>
        usePeriodicReleaseDigest({
          releases: [makeRelease()],
          readReleases: new Set<number>(),
          monitorConfig: config,
          onSaveMonitorConfig,
          toast: mocks.toast,
        }),
      { initialProps: { config: monitorConfig } },
    );

    let digest: unknown = null;
    await act(async () => {
      digest = await result.current.generateDigest({ deliverNotifications: false });
    });
    rerender({ config: monitorConfig });

    await act(async () => {
      const ok = await result.current.dispatchDigestToWebhooks(digest as never, { silent: true });
      expect(ok).toBe(false);
    });
    expect(appendFailed).toHaveBeenCalledTimes(1);
    const failures = appendFailed.mock.calls[0][1] as Array<{ channelId: string }>;
    expect(failures[0].channelId).toBe('ch-fail');
  });

  it('saves the schedule config only when the scheduled run delivers notifications', async () => {
    const onSaveMonitorConfig = vi.fn();
    const monitorConfig = makeMonitorConfig();
    monitorConfig.periodicDigest = { ...monitorConfig.periodicDigest!, enabled: false };
    const { result } = renderHook(() =>
      usePeriodicReleaseDigest({
        releases: [makeRelease()],
        readReleases: new Set<number>(),
        monitorConfig,
        onSaveMonitorConfig,
        toast: mocks.toast,
      }),
    );

    await act(async () => {
      await result.current.generateDigest({ deliverNotifications: true, silent: true });
    });
    expect(onSaveMonitorConfig).toHaveBeenCalledTimes(1);
    expect(onSaveMonitorConfig.mock.calls[0][0].periodicDigest.lastGeneratedAt).toEqual(
      expect.any(String),
    );
    expect(mocks.saveDigestConfig).not.toHaveBeenCalled();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { DialogProvider } from '../../../hooks/useDialog';
import * as releaseWebhookService from '../../../services/releaseWebhookService';
import * as releaseMonitorStorage from '../../../services/releaseMonitorStorage';
import type { WebhookDeliveryFailure } from '../../../types/releaseMonitor';

const mockStoreState = {
  user: { id: 1, login: 'tester', avatar_url: '' },
  githubToken: 'ghp_test',
  repositories: [],
  releases: [],
  releaseSubscriptions: new Set<number>(),
  readReleases: new Set<number>(),
  releaseSourceSettings: {
    starredEnabled: true,
    watchEnabled: false,
    customEnabled: false,
    watchCustomReleaseRepos: [],
    customReleaseRepos: [],
  },
  setReleases: vi.fn(),
  markReleaseAsRead: vi.fn(),
  markReleaseAsUnread: vi.fn(),
  markAllReleasesAsRead: vi.fn(),
  markReleasesAsReadByIds: vi.fn(),
  restoreReleasesReadSnapshot: vi.fn(),
  setLastReleaseRefreshTime: vi.fn(),
  setRepositories: vi.fn(),
  setReleaseSourceSettings: vi.fn(),
  toggleReleaseSubscription: vi.fn(),
  setReleaseSubscriptions: vi.fn(),
  lastReleaseRefreshTime: null,
};

vi.mock('../../../store/useAppStore', () => {
  const useAppStoreMock = ((selector?: (state: typeof mockStoreState) => unknown) =>
    selector ? selector(mockStoreState) : mockStoreState) as unknown as {
    <T>(selector?: (state: typeof mockStoreState) => T): T;
    getState: () => typeof mockStoreState;
    setState: (patch: Partial<typeof mockStoreState>) => void;
  };
  useAppStoreMock.getState = () => mockStoreState;
  useAppStoreMock.setState = (patch) => {
    Object.assign(mockStoreState, patch);
  };
  return { useAppStore: useAppStoreMock };
});

import { useReleaseTimelineActions } from './useReleaseTimelineActions';

const makeFailure = (): WebhookDeliveryFailure => ({
  id: 'fail-1',
  channelId: 'ch-1',
  channelName: 'Local ntfy',
  repoFullName: 'acme/demo',
  tagName: 'v1.0.0',
  releaseName: 'v1.0.0',
  releaseUrl: 'https://github.com/acme/demo/releases/tag/v1.0.0',
  publishedAt: '2026-06-10T09:50:00.000Z',
  summary: 'Release notes',
  error: 'HTTP 502 Bad Gateway',
  statusCode: 502,
  failedAt: '2026-06-10T10:00:00.000Z',
});

describe('useReleaseTimelineActions resendFailedWebhook IPC vs Web routing', () => {
  beforeEach(() => {
    vi.spyOn(releaseMonitorStorage, 'loadReleaseMonitorSnapshot').mockReturnValue({
      config: {
        enabled: true,
        intervalMinutes: 30,
        desktopNotificationEnabled: true,
        aggregateSummary: false,
        quietHours: { enabled: false, start: '23:00', end: '08:00', webhookPolicy: 'skip' },
        webhooks: [
          {
            id: 'ch-1',
            name: 'Local ntfy',
            enabled: true,
            template: 'ntfy',
            url: 'http://127.0.0.1:8080/releases',
            method: 'POST',
          },
        ],
      },
      repoRules: {},
      repoHealth: {},
      failedDeliveries: [makeFailure()],
    });
    vi.spyOn(releaseMonitorStorage, 'removeFailedWebhookDelivery').mockImplementation(() =>
      releaseMonitorStorage.loadReleaseMonitorSnapshot(null),
    );
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).electronAPI;
    vi.restoreAllMocks();
  });

  it('routes resendFailedWebhook through Electron releaseMonitor.resendWebhook IPC on desktop', async () => {
    const resendWebhookIpc = vi.fn().mockResolvedValue({ ok: true, statusCode: 200 });
    const sendWebhookPayloadSpy = vi.spyOn(releaseWebhookService, 'sendWebhookPayload');

    (window as unknown as Record<string, unknown>).electronAPI = {
      releaseMonitor: {
        resendWebhook: resendWebhookIpc,
      },
    };

    const { result } = renderHook(() => useReleaseTimelineActions(), {
      wrapper: DialogProvider,
    });

    let ok = false;
    await act(async () => {
      ok = await result.current.resendFailedWebhook(makeFailure());
    });

    expect(ok).toBe(true);
    expect(resendWebhookIpc).toHaveBeenCalledTimes(1);
    expect(sendWebhookPayloadSpy).not.toHaveBeenCalled();
  });

  it('falls back to sendWebhookPayload when Electron IPC is unavailable (Web)', async () => {
    const sendWebhookPayloadSpy = vi
      .spyOn(releaseWebhookService, 'sendWebhookPayload')
      .mockResolvedValue({
        ok: true,
        statusCode: 200,
        message: 'OK',
      });

    const { result } = renderHook(() => useReleaseTimelineActions(), {
      wrapper: DialogProvider,
    });

    let ok = false;
    await act(async () => {
      ok = await result.current.resendFailedWebhook(makeFailure());
    });

    expect(ok).toBe(true);
    expect(sendWebhookPayloadSpy).toHaveBeenCalledTimes(1);
  });
});

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  readProfiles: vi.fn(),
  removeProfileFromRegistry: vi.fn(),
  flushProfileRegistryWrites: vi.fn(),
  clearProfileLocalStorage: vi.fn(),
  clearPendingSeed: vi.fn(),
  deleteProfileIndexedDbs: vi.fn(),
  flushPendingIdbWrites: vi.fn(),
  clearEncryptedXAuthViaDesktop: vi.fn(),
  clearHealthEnrichmentCache: vi.fn(),
  flushPendingPersistSnapshot: vi.fn(),
  flushAutoSyncBeforeSwitch: vi.fn(),
  startAutoSync: vi.fn(),
  loggerErrorFromError: vi.fn(),
  dropProfile: vi.fn(),
}));

vi.mock('../services/backendAdapter', () => ({
  backend: {
    isAvailable: false,
    profilesSupported: false,
    profilesUnsupportedWarning: false,
    subscribeAvailability: () => () => {},
  },
}));
vi.mock('../services/autoSync', () => ({
  flushAutoSyncBeforeSwitch: mocks.flushAutoSyncBeforeSwitch,
  startAutoSync: mocks.startAutoSync,
}));
vi.mock('../services/githubApiFactory', () => ({ createGitHubApiService: vi.fn() }));
vi.mock('../services/electronProxy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/electronProxy')>()),
  clearEncryptedXAuthViaDesktop: mocks.clearEncryptedXAuthViaDesktop,
}));
vi.mock('../services/indexedDbStorage', () => ({
  deleteProfileIndexedDbs: mocks.deleteProfileIndexedDbs,
  flushPendingIdbWrites: mocks.flushPendingIdbWrites,
}));
vi.mock('../services/repositoryHealthEnrichmentCache', () => ({
  clearHealthEnrichmentCache: mocks.clearHealthEnrichmentCache,
}));
vi.mock('../services/profileStorage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/profileStorage')>()),
  readProfiles: mocks.readProfiles,
  removeProfileFromRegistry: mocks.removeProfileFromRegistry,
  flushProfileRegistryWrites: mocks.flushProfileRegistryWrites,
  clearProfileLocalStorage: mocks.clearProfileLocalStorage,
  clearPendingSeed: mocks.clearPendingSeed,
}));
vi.mock('../i18n/useT', () => ({ useT: () => (key: string) => key }));
vi.mock('../services/logger', () => ({
  logger: { errorFromError: mocks.loggerErrorFromError },
}));
vi.mock('../store/persistence/authStorage', () => ({ writeSessionBackendSecret: vi.fn() }));
vi.mock('../store/persistence/storage', () => ({
  flushPendingPersistSnapshot: mocks.flushPendingPersistSnapshot,
}));
vi.mock('../store/useAppStore', () => ({
  useAppStore: { getState: () => ({}) },
}));
vi.mock('../components/settings/SettingsDirtyContext', () => ({
  setBypassSettingsBeforeUnload: vi.fn(),
}));

import { useAccountProfiles } from './useAccountProfiles';

const TARGET_PROFILE_ID = 'p_target';

describe('useAccountProfiles removeProfile', () => {
  beforeEach(() => {
    mocks.readProfiles.mockReturnValue([
      { id: 'default', login: 'me' },
      { id: TARGET_PROFILE_ID, login: 'other' },
    ]);
    mocks.removeProfileFromRegistry.mockReturnValue([{ id: 'default', login: 'me' }]);
    mocks.flushProfileRegistryWrites.mockResolvedValue(undefined);
    mocks.deleteProfileIndexedDbs.mockResolvedValue(undefined);
    mocks.clearEncryptedXAuthViaDesktop.mockResolvedValue(undefined);
    mocks.dropProfile.mockResolvedValue({ dropped: true, deletedFiles: 3 });
    mocks.flushAutoSyncBeforeSwitch.mockResolvedValue(true);
    delete (window as { electronAPI?: unknown }).electronAPI;
  });

  afterEach(() => {
    delete (window as { electronAPI?: unknown }).electronAPI;
    vi.clearAllMocks();
  });

  it('drops the desktop vector store profile before removing the registry entry', async () => {
    window.electronAPI = {
      vectorStore: { dropProfile: mocks.dropProfile },
    } as unknown as typeof window.electronAPI;

    const { result } = renderHook(() => useAccountProfiles());
    await act(async () => {
      await result.current.removeProfile(TARGET_PROFILE_ID);
    });

    expect(mocks.dropProfile).toHaveBeenCalledWith({ profileId: TARGET_PROFILE_ID });
    expect(mocks.removeProfileFromRegistry).toHaveBeenCalledWith(TARGET_PROFILE_ID);
    expect(mocks.dropProfile.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.removeProfileFromRegistry.mock.invocationCallOrder[0],
    );
  });

  it('aborts deletion without touching the registry when dropProfile rejects', async () => {
    mocks.dropProfile.mockRejectedValueOnce(new Error('disk busy'));
    window.electronAPI = {
      vectorStore: { dropProfile: mocks.dropProfile },
    } as unknown as typeof window.electronAPI;

    const { result } = renderHook(() => useAccountProfiles());
    let thrown: unknown;
    await act(async () => {
      try {
        await result.current.removeProfile(TARGET_PROFILE_ID);
      } catch (error) {
        thrown = error;
      }
    });

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe('accountSwitcher.remove-account-failed');
    expect(mocks.loggerErrorFromError).toHaveBeenCalled();
    expect(mocks.deleteProfileIndexedDbs).not.toHaveBeenCalled();
    expect(mocks.clearProfileLocalStorage).not.toHaveBeenCalled();
    expect(mocks.removeProfileFromRegistry).not.toHaveBeenCalled();
  });

  it('aborts deletion when dropProfile resolves with success false', async () => {
    mocks.dropProfile.mockResolvedValueOnce({ success: false, error: 'disk busy' });
    window.electronAPI = {
      vectorStore: { dropProfile: mocks.dropProfile },
    } as unknown as typeof window.electronAPI;

    const { result } = renderHook(() => useAccountProfiles());
    let thrown: unknown;
    await act(async () => {
      try {
        await result.current.removeProfile(TARGET_PROFILE_ID);
      } catch (error) {
        thrown = error;
      }
    });

    expect((thrown as Error).message).toBe('accountSwitcher.remove-account-failed');
    expect(mocks.removeProfileFromRegistry).not.toHaveBeenCalled();
  });

  it('falls back gracefully in web mode without a desktop bridge', async () => {
    const { result } = renderHook(() => useAccountProfiles());
    await act(async () => {
      await result.current.removeProfile(TARGET_PROFILE_ID);
    });

    expect(mocks.deleteProfileIndexedDbs).toHaveBeenCalledWith(TARGET_PROFILE_ID);
    expect(mocks.removeProfileFromRegistry).toHaveBeenCalledWith(TARGET_PROFILE_ID);
    expect(mocks.dropProfile).not.toHaveBeenCalled();
  });
});

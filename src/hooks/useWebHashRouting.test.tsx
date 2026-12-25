import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NAVIGATE_SETTINGS_TAB_EVENT,
  PENDING_SETTINGS_TAB_KEY,
  syncSettingsTabHash,
  useWebHashRouting,
} from './useWebHashRouting';
import {
  _resetSettingsDirtyRegistryForTests,
  setGlobalSettingsDirtyEntry,
} from '../components/settings/SettingsDirtyContext';
import type { AppView } from '../utils/webHashRoute';

const mocks = vi.hoisted(() => {
  const storeState = {
    currentView: 'repositories' as AppView,
    selectedCategory: 'all',
    similarView: null as { active: boolean } | null,
    setCurrentView: vi.fn((view: AppView) => {
      storeState.currentView = view;
    }),
    setSelectedCategory: vi.fn((category: string) => {
      storeState.selectedCategory = category;
    }),
    exitSimilarView: vi.fn(() => {
      storeState.similarView = null;
    }),
  };

  return {
    storeState,
    isElectron: vi.fn(() => false),
  };
});

vi.mock('../store/useAppStore', () => ({
  useAppStore: {
    getState: () => mocks.storeState,
  },
}));

vi.mock('../services/electronProxy', () => ({
  isElectron: mocks.isElectron,
}));

describe('useWebHashRouting', () => {
  beforeEach(() => {
    mocks.isElectron.mockReturnValue(false);
    mocks.storeState.currentView = 'repositories';
    mocks.storeState.selectedCategory = 'all';
    mocks.storeState.similarView = null;
    mocks.storeState.setCurrentView.mockClear();
    mocks.storeState.setSelectedCategory.mockClear();
    mocks.storeState.exitSimilarView.mockClear();
    _resetSettingsDirtyRegistryForTests();
    sessionStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  it('restores view and category from initial hash on reload', async () => {
    mocks.storeState.currentView = 'releases';
    window.history.replaceState(null, '', '/#/repos?category=ai-tools');

    renderHook(() =>
      useWebHashRouting({
        hasHydrated: true,
        isAuthenticated: true,
        currentView: 'releases',
        selectedCategory: 'all',
      }),
    );

    expect(mocks.storeState.setCurrentView).toHaveBeenCalledWith('repositories');
    expect(mocks.storeState.setSelectedCategory).toHaveBeenCalledWith('ai-tools');
    expect(window.location.hash).toBe('#/repos?category=ai-tools');
  });

  it('restores settings tab from initial hash bookmark', () => {
    const receivedTabs: Array<{ tab: string; fromHash?: boolean }> = [];
    const listener = (e: Event) => {
      receivedTabs.push((e as CustomEvent<{ tab: string; fromHash?: boolean }>).detail);
    };
    window.addEventListener(NAVIGATE_SETTINGS_TAB_EVENT, listener);

    window.history.replaceState(null, '', '/#/settings?tab=ai');

    renderHook(() =>
      useWebHashRouting({
        hasHydrated: true,
        isAuthenticated: true,
        currentView: 'repositories',
        selectedCategory: 'all',
      }),
    );

    expect(mocks.storeState.setCurrentView).toHaveBeenCalledWith('settings');
    expect(sessionStorage.getItem(PENDING_SETTINGS_TAB_KEY)).toBe('ai');
    expect(receivedTabs).toEqual([{ tab: 'ai', fromHash: true }]);

    window.removeEventListener(NAVIGATE_SETTINGS_TAB_EVENT, listener);
  });

  it('keeps hash rewritten by navigation listener during initial settings restore', () => {
    const listener = () => {
      syncSettingsTabHash('diagnostics', 'replace');
    };
    window.addEventListener(NAVIGATE_SETTINGS_TAB_EVENT, listener);
    window.history.replaceState(null, '', '/#/settings?tab=network');

    renderHook(() =>
      useWebHashRouting({
        hasHydrated: true,
        isAuthenticated: true,
        currentView: 'repositories',
        selectedCategory: 'all',
      }),
    );

    expect(window.location.hash).toBe('#/settings?tab=diagnostics');
    window.removeEventListener(NAVIGATE_SETTINGS_TAB_EVENT, listener);
  });

  it('pushes hash history entries when view changes in-app and responds to hashchange', () => {
    const pushSpy = vi.spyOn(window.history, 'pushState');

    const { rerender } = renderHook(
      (props: { currentView: AppView; selectedCategory: string }) =>
        useWebHashRouting({
          hasHydrated: true,
          isAuthenticated: true,
          currentView: props.currentView,
          selectedCategory: props.selectedCategory,
        }),
      {
        initialProps: { currentView: 'repositories' as AppView, selectedCategory: 'all' },
      },
    );

    expect(window.location.hash).toBe('#/repos');
    expect(pushSpy).not.toHaveBeenCalled();

    rerender({ currentView: 'releases', selectedCategory: 'all' });
    expect(window.location.hash).toBe('#/releases');
    expect(pushSpy).toHaveBeenCalledTimes(1);

    // 模拟浏览器后退或地址栏切换至 #/forks
    act(() => {
      window.history.replaceState(null, '', '/#/forks');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });

    expect(mocks.storeState.setCurrentView).toHaveBeenCalledWith('forks');
    pushSpy.mockRestore();
  });

  it('syncs settings sub-tab hash in web mode and stays silent in Electron', () => {
    syncSettingsTabHash('webdav');
    expect(window.location.hash).toBe('#/settings?tab=webdav');

    mocks.isElectron.mockReturnValue(true);
    window.history.replaceState(null, '', '/');

    renderHook(() =>
      useWebHashRouting({
        hasHydrated: true,
        isAuthenticated: true,
        currentView: 'releases',
        selectedCategory: 'all',
      }),
    );

    syncSettingsTabHash('ai');
    expect(window.location.hash).toBe('');
  });

  it('clears the pending settings tab when browser navigation leaves the settings route', () => {
    window.history.replaceState(null, '', '/#/repos');
    renderHook(() =>
      useWebHashRouting({
        hasHydrated: true,
        isAuthenticated: true,
        currentView: 'repositories',
        selectedCategory: 'all',
      }),
    );

    sessionStorage.setItem(PENDING_SETTINGS_TAB_KEY, 'ai');
    act(() => {
      window.history.replaceState(null, '', '/#/forks');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });

    expect(sessionStorage.getItem(PENDING_SETTINGS_TAB_KEY)).toBeNull();
  });

  it('exits active similarView when navigating back to #/repos even if category stays unchanged', () => {
    mocks.storeState.currentView = 'repositories';
    mocks.storeState.selectedCategory = 'ai-tools';
    mocks.storeState.similarView = { active: true };
    window.history.replaceState(null, '', '/#/repos?category=ai-tools');

    renderHook(() =>
      useWebHashRouting({
        hasHydrated: true,
        isAuthenticated: true,
        currentView: 'repositories',
        selectedCategory: 'ai-tools',
      }),
    );

    expect(mocks.storeState.exitSimilarView).toHaveBeenCalledTimes(1);

    mocks.storeState.similarView = { active: true };
    act(() => {
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });

    expect(mocks.storeState.exitSimilarView).toHaveBeenCalledTimes(2);
  });

  it('intercepts leaving dirty settings via hashchange and restores hash when cancelled', async () => {
    mocks.storeState.currentView = 'settings';
    window.history.replaceState(null, '', '/#/settings?tab=vectorSearch');
    setGlobalSettingsDirtyEntry({ isDirty: true });

    const confirmLeaveSettings = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    renderHook(() =>
      useWebHashRouting({
        hasHydrated: true,
        isAuthenticated: true,
        currentView: 'settings',
        selectedCategory: 'all',
        confirmLeaveSettings,
      }),
    );

    // 1. User hits browser Back to #/repos, then cancels in dialog -> hash rolled back, stays on settings
    act(() => {
      window.history.replaceState(null, '', '/#/repos');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });

    await waitFor(() => {
      expect(confirmLeaveSettings).toHaveBeenCalledWith('repositories');
    });
    expect(mocks.storeState.setCurrentView).not.toHaveBeenCalledWith('repositories');
    expect(window.location.hash).toBe('#/settings?tab=vectorSearch');

    // 2. User navigates to #/forks and confirms leave -> view switches
    act(() => {
      window.history.replaceState(null, '', '/#/forks');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });

    await waitFor(() => {
      expect(mocks.storeState.setCurrentView).toHaveBeenCalledWith('forks');
    });
  });

  it('ignores duplicate popstate/hashchange events while a leave confirmation is pending and ignores late resolution after unmount', async () => {
    mocks.storeState.currentView = 'settings';
    window.history.replaceState(null, '', '/#/settings?tab=vectorSearch');
    setGlobalSettingsDirtyEntry({ isDirty: true });

    let resolveConfirm!: (allowed: boolean) => void;
    const confirmLeaveSettings = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveConfirm = resolve;
        }),
    );

    const { unmount } = renderHook(() =>
      useWebHashRouting({
        hasHydrated: true,
        isAuthenticated: true,
        currentView: 'settings',
        selectedCategory: 'all',
        confirmLeaveSettings,
      }),
    );

    act(() => {
      window.history.replaceState(null, '', '/#/repos');
      window.dispatchEvent(new PopStateEvent('popstate'));
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });

    expect(confirmLeaveSettings).toHaveBeenCalledTimes(1);
    expect(window.location.hash).toBe('#/repos');

    unmount();

    await act(async () => {
      resolveConfirm(true);
      await Promise.resolve();
    });

    expect(mocks.storeState.setCurrentView).not.toHaveBeenCalledWith('repositories');
  });

  it('rolls back previousHash and clears re-entry guard when confirmLeaveSettings rejects', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.storeState.currentView = 'settings';
    window.history.replaceState(null, '', '/#/settings?tab=vectorSearch');
    setGlobalSettingsDirtyEntry({ isDirty: true });

    const confirmLeaveSettings = vi
      .fn()
      .mockRejectedValueOnce(new Error('save failed'))
      .mockResolvedValueOnce(true);

    renderHook(() =>
      useWebHashRouting({
        hasHydrated: true,
        isAuthenticated: true,
        currentView: 'settings',
        selectedCategory: 'all',
        confirmLeaveSettings,
      }),
    );

    // 1. Navigating away triggers confirmLeaveSettings which rejects -> hash rolls back, stays on settings
    act(() => {
      window.history.replaceState(null, '', '/#/repos');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });

    await waitFor(() => {
      expect(window.location.hash).toBe('#/settings?tab=vectorSearch');
    });
    expect(confirmLeaveSettings).toHaveBeenCalledTimes(1);
    expect(confirmLeaveSettings).toHaveBeenCalledWith('repositories');
    expect(mocks.storeState.setCurrentView).not.toHaveBeenCalledWith('repositories');
    expect(consoleErrorSpy).toHaveBeenCalledTimes(1);

    // 2. Subsequent hash navigation is not locked and succeeds when allowed
    act(() => {
      window.history.replaceState(null, '', '/#/forks');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });

    await waitFor(() => {
      expect(mocks.storeState.setCurrentView).toHaveBeenCalledWith('forks');
    });
    expect(confirmLeaveSettings).toHaveBeenCalledTimes(2);
    expect(confirmLeaveSettings).toHaveBeenLastCalledWith('forks');
    expect(window.location.hash).toBe('#/forks');

    consoleErrorSpy.mockRestore();
  });
});

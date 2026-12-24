import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NAVIGATE_SETTINGS_TAB_EVENT,
  PENDING_SETTINGS_TAB_KEY,
  syncSettingsTabHash,
  useWebHashRouting,
} from './useWebHashRouting';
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
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NAVIGATE_SETTINGS_TAB_EVENT, PENDING_SETTINGS_TAB_KEY } from '../hooks/useWebHashRouting';
import { useAppStore } from '../store/useAppStore';
import { navigateToSettingsTab } from './settingsNavigation';
import { resolveSettingsTabTarget } from './webHashRoute';

const mocks = vi.hoisted(() => ({
  currentView: 'repositories' as string,
  setCurrentView: vi.fn(),
  setSettingsReturnView: vi.fn(),
}));

describe('navigateToSettingsTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    mocks.currentView = 'repositories';
    Object.assign(useAppStore, {
      getState: () => ({
        currentView: mocks.currentView,
        setCurrentView: mocks.setCurrentView,
        setSettingsReturnView: mocks.setSettingsReturnView,
      }),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('persists PENDING_SETTINGS_TAB_KEY, records origin view, switches view to settings, and dispatches NAVIGATE_SETTINGS_TAB_EVENT', () => {
    const events: CustomEvent<{ tab: string }>[] = [];
    const listener = (event: Event) => {
      events.push(event as CustomEvent<{ tab: string }>);
    };
    window.addEventListener(NAVIGATE_SETTINGS_TAB_EVENT, listener);

    try {
      navigateToSettingsTab('ai');
      expect(sessionStorage.getItem(PENDING_SETTINGS_TAB_KEY)).toBe('ai');
      expect(mocks.setSettingsReturnView).toHaveBeenCalledWith('repositories');
      expect(mocks.setCurrentView).toHaveBeenCalledWith('settings');
      expect(events).toHaveLength(1);
      expect(events[0].detail).toEqual({ tab: 'ai' });

      mocks.currentView = 'settings';
      mocks.setSettingsReturnView.mockClear();
      navigateToSettingsTab('webdav');
      expect(sessionStorage.getItem(PENDING_SETTINGS_TAB_KEY)).toBe('webdav');
      expect(mocks.setSettingsReturnView).not.toHaveBeenCalled();
      expect(events).toHaveLength(2);
      expect(events[1].detail).toEqual({ tab: 'webdav' });
    } finally {
      window.removeEventListener(NAVIGATE_SETTINGS_TAB_EVENT, listener);
    }
  });

  it('still switches view and dispatches event when sessionStorage throws', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });
    const dispatchSpy = vi.spyOn(window, 'dispatchEvent');

    navigateToSettingsTab('webdav');

    expect(mocks.setCurrentView).toHaveBeenCalledWith('settings');
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: NAVIGATE_SETTINGS_TAB_EVENT,
        detail: { tab: 'webdav' },
      }),
    );
  });

  it('uses tab ids that resolve to the consolidated AI and WebDAV settings sub-tabs', () => {
    expect(resolveSettingsTabTarget('ai')).toEqual({ section: 'aiSearch', subTab: 'ai' });
    expect(resolveSettingsTabTarget('webdav')).toEqual({ section: 'syncData', subTab: 'webdav' });
  });
});

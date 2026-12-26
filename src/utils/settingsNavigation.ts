import {
  NAVIGATE_SETTINGS_TAB_EVENT,
  PENDING_SETTINGS_TAB_KEY,
  type NavigateSettingsTabEventDetail,
} from '../hooks/useWebHashRouting';
import { useAppStore } from '../store/useAppStore';
import type { SettingsTabId } from './webHashRoute';

/**
 * Deep-link to a specific Settings tab/sub-tab from any view or toast action.
 * Persists the target tab for initial SettingsPanel mount, switches the active
 * view to Settings, and dispatches the navigation event for an already-mounted
 * SettingsPanel.
 */
export function navigateToSettingsTab(tab: SettingsTabId): void {
  try {
    sessionStorage.setItem(PENDING_SETTINGS_TAB_KEY, tab);
  } catch {
    // Ignore storage restrictions and still attempt view + event navigation.
  }

  const store = typeof useAppStore.getState === 'function' ? useAppStore.getState() : undefined;
  const originView = store?.currentView;
  if (originView && originView !== 'settings') {
    store?.setSettingsReturnView?.(originView);
  }
  store?.setCurrentView?.('settings');

  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<NavigateSettingsTabEventDetail>(NAVIGATE_SETTINGS_TAB_EVENT, {
        detail: { tab },
      }),
    );
  }
}

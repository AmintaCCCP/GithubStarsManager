import { App } from '@capacitor/app';
import { useAppStore } from '../store/useAppStore';
import type { AppState } from '../types';
import { openExternalUrl } from '../utils/openExternalUrl';
import { logger } from './logger';

export function installAndroidRuntime(): void {
  document.documentElement.dataset.nativePlatform = 'android';

  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0 || !(event.target instanceof Element)) return;
    const link = event.target.closest<HTMLAnchorElement>('a[href]');
    if (!link || link.hasAttribute('download') || link.origin === window.location.origin) return;
    if (link.protocol !== 'https:' && link.protocol !== 'http:') return;
    event.preventDefault();
    openExternalUrl(link.href);
  });

  const history: AppState['currentView'][] = [];
  let goingBack = false;
  useAppStore.subscribe((state, previous) => {
    if (state.user?.id !== previous.user?.id) {
      history.length = 0;
      return;
    }
    if (!previous.hasHydrated || !state.isAuthenticated || !previous.isAuthenticated || goingBack) return;
    if (state.currentView !== previous.currentView) history.push(previous.currentView);
  });

  void App.addListener('backButton', () => {
    // Radix dialogs, sheets, and menus already implement Escape dismissal.
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    if (!document.dispatchEvent(escape)) return;

    const state = useAppStore.getState();
    if (state.isAuthenticated && state.similarView?.active) {
      state.exitSimilarView();
      return;
    }

    const view = history.pop() ?? (state.currentView !== 'repositories' ? 'repositories' : undefined);
    if (state.isAuthenticated && view) {
      goingBack = true;
      state.setCurrentView(view);
      goingBack = false;
      return;
    }

    void App.minimizeApp();
  }).catch((error: unknown) => logger.errorFromError('android', 'Failed to register Back navigation', error));
}

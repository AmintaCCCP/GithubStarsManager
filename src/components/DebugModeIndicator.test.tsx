import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DebugModeIndicator } from './DebugModeIndicator';
import { useAppStore } from '../store/useAppStore';
import { NAVIGATE_SETTINGS_TAB_EVENT, PENDING_SETTINGS_TAB_KEY } from '../hooks/useWebHashRouting';

const disableBackendDebugMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));

vi.mock('../features/settings/hooks/useDebugActions', () => ({
  useDebugActions: () => ({
    disableBackendDebug: disableBackendDebugMock,
  }),
}));

describe('DebugModeIndicator', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.setItem('gsm:frontend-debug', 'true');
  });

  afterEach(() => {
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it('renders localized title attribute matching the current UI language', () => {
    render(<DebugModeIndicator />);
    const button = screen.getByRole('button', { name: /DEBUG/i });
    expect(button).toHaveAttribute('title', '点击关闭调试模式并打开日志');
  });

  it('uses Japanese translation when store language is ja', () => {
    vi.mocked(useAppStore).mockImplementation((selector) => {
      const state = {
        language: 'ja',
        setCurrentView: vi.fn(),
      } as unknown as Parameters<NonNullable<typeof selector>>[0];
      return selector ? selector(state) : state;
    });

    render(<DebugModeIndicator />);
    const button = screen.getByRole('button', { name: /DEBUG/i });
    expect(button).toHaveAttribute('title', 'クリックしてデバッグモードを無効にし、ログを開く');
  });

  it('disables debug mode and delegates to navigateToSettingsTab("logs") recording settingsReturnView', async () => {
    const setCurrentView = vi.fn();
    const setSettingsReturnView = vi.fn();
    const storeState = {
      language: 'en' as const,
      currentView: 'releases' as const,
      setCurrentView,
      setSettingsReturnView,
    };
    vi.mocked(useAppStore).mockImplementation((selector) =>
      selector
        ? selector(storeState as unknown as Parameters<NonNullable<typeof selector>>[0])
        : storeState,
    );
    (useAppStore as unknown as { getState: () => typeof storeState }).getState = () => storeState;

    const navigateListener = vi.fn();
    window.addEventListener(NAVIGATE_SETTINGS_TAB_EVENT, navigateListener);

    render(<DebugModeIndicator />);
    fireEvent.click(screen.getByRole('button', { name: /DEBUG/i }));

    await waitFor(() => {
      expect(setCurrentView).toHaveBeenCalledWith('settings');
    });
    expect(sessionStorage.getItem('gsm:frontend-debug')).toBe('false');
    expect(sessionStorage.getItem(PENDING_SETTINGS_TAB_KEY)).toBe('logs');
    expect(setSettingsReturnView).toHaveBeenCalledWith('releases');
    expect(navigateListener).toHaveBeenCalledTimes(1);
    const event = navigateListener.mock.calls[0][0] as CustomEvent<{ tab: string }>;
    expect(event.detail).toEqual({ tab: 'logs' });

    window.removeEventListener(NAVIGATE_SETTINGS_TAB_EVENT, navigateListener);
  });
});

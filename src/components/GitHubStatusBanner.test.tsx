import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { githubStatusStore } from '../hooks/githubStatusStore';
import { NAVIGATE_SETTINGS_TAB_EVENT } from '../hooks/useWebHashRouting';
import { GitHubStatusBanner } from './GitHubStatusBanner';

const mocks = vi.hoisted(() => ({
  setCurrentView: vi.fn(),
}));

vi.mock('../store/useAppStore', () => ({
  useAppStore: Object.assign(
    vi.fn(
      (
        selector?: (state: {
          language: 'en';
          setCurrentView: typeof mocks.setCurrentView;
        }) => unknown,
      ) => {
        const state = { language: 'en' as const, setCurrentView: mocks.setCurrentView };
        return selector ? selector(state) : state;
      },
    ),
    {
      getState: () => ({
        language: 'en' as const,
        setCurrentView: mocks.setCurrentView,
      }),
    },
  ),
}));

describe('GitHubStatusBanner', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T00:00:00.000Z'));
    vi.clearAllMocks();
    githubStatusStore.resetForTest();
  });

  afterEach(() => {
    githubStatusStore.resetForTest();
    vi.useRealTimers();
  });

  it('renders nothing when neither rate-limit wait nor token-expired is active', () => {
    const { container } = render(<GitHubStatusBanner />);
    expect(container.firstChild).toBeNull();
  });

  it('shows a live MM:SS countdown for rate-limit wait and aborts when Cancel sync is clicked', () => {
    const onCancel = vi.fn();
    githubStatusStore.beginRateLimitWait({
      source: 'gists',
      resetAt: Date.now() + 65_000,
      remaining: 0,
      onCancel,
    });

    render(<GitHubStatusBanner />);

    expect(screen.getByText(/01:05/)).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(screen.getByText(/01:02/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel sync' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Cancel sync' })).toBeNull();
  });

  it('shows persistent token-expired banner and navigates to general Settings on Update token', () => {
    githubStatusStore.reportTokenExpired();

    const receivedEvents: CustomEvent[] = [];
    const listener = (event: Event) => {
      receivedEvents.push(event as CustomEvent);
    };
    window.addEventListener(NAVIGATE_SETTINGS_TAB_EVENT, listener);

    render(<GitHubStatusBanner />);

    expect(screen.getByText(/HTTP 401/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Update token' }));
    act(() => {
      vi.advanceTimersByTime(0);
    });

    expect(mocks.setCurrentView).toHaveBeenCalledWith('settings');
    expect(receivedEvents).toHaveLength(1);
    expect(receivedEvents[0].detail).toEqual({ tab: 'general' });

    window.removeEventListener(NAVIGATE_SETTINGS_TAB_EVENT, listener);
  });
});

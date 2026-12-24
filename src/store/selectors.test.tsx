import { act, render, screen } from '@testing-library/react';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppStoreState } from './types';
import { selectAppShellState, selectForkTimelineState } from './selectors';

interface SelectorTestState {
  user: AppStoreState['user'];
  forks: AppStoreState['forks'];
  readForks: AppStoreState['readForks'];
  githubToken: AppStoreState['githubToken'];
  language: AppStoreState['language'];
  markForkAsRead: AppStoreState['markForkAsRead'];
  forkSearchQuery: AppStoreState['forkSearchQuery'];
  forkIsRefreshing: AppStoreState['forkIsRefreshing'];
  setForkSearchQuery: AppStoreState['setForkSearchQuery'];
  setForkIsRefreshing: AppStoreState['setForkIsRefreshing'];
  readReleases: Set<number>;
}

const useSelectorTestStore = create<SelectorTestState>()(() => ({
  user: null,
  forks: [],
  readForks: new Set(),
  githubToken: null,
  language: 'en',
  markForkAsRead: vi.fn(),
  forkSearchQuery: '',
  forkIsRefreshing: false,
  setForkSearchQuery: vi.fn(),
  setForkIsRefreshing: vi.fn(),
  readReleases: new Set(),
}));

const renderSpy = vi.fn();

const ForkTimelineSelectorProbe = () => {
  const selection = useSelectorTestStore(
    useShallow((state) => selectForkTimelineState(state as unknown as AppStoreState)),
  );
  renderSpy();
  return <output data-testid="fork-count">{selection.forks.length}</output>;
};

describe('typed Store selectors', () => {
  afterEach(() => {
    renderSpy.mockReset();
    useSelectorTestStore.setState({ readReleases: new Set() });
  });

  it('does not rerender a fork-timeline subscriber for an unrelated release read-state update', () => {
    render(<ForkTimelineSelectorProbe />);
    expect(screen.getByTestId('fork-count')).toBeInTheDocument();
    expect(renderSpy).toHaveBeenCalledTimes(1);

    act(() => {
      useSelectorTestStore.setState({ readReleases: new Set([-1]) });
    });

    expect(renderSpy).toHaveBeenCalledTimes(1);
  });

  it('omits repositories, searchResults, and searchFilters from selectAppShellState', () => {
    const shell = selectAppShellState(useSelectorTestStore.getState() as unknown as AppStoreState);
    expect(shell).not.toHaveProperty('repositories');
    expect(shell).not.toHaveProperty('searchResults');
    expect(shell).not.toHaveProperty('searchFilters');
  });
});

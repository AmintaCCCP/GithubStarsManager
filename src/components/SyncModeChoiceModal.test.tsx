import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SyncModeChoiceModal } from './SyncModeChoiceModal';
import { useAppStore } from '../store/useAppStore';
import enApp from '../locales/en/app.json';

const syncStarsMock = vi.fn().mockResolvedValue(undefined);

vi.mock('../store/useAppStore', () => ({
  useAppStore: vi.fn(),
}));

vi.mock('../features/repositories/hooks/useSearchActions', () => ({
  useSearchActions: () => ({
    syncStars: syncStarsMock,
  }),
}));

const createStoreState = () => ({
  syncModeConfigured: false,
  syncMode: 'stars' as 'stars' | 'stars-and-lists',
  isSyncingStars: false,
  githubToken: 'ghp_valid_token' as string | null,
  setSyncMode: vi.fn(),
  setSyncModeConfigured: vi.fn(),
});

let storeState = createStoreState();
const mockUseAppStore = vi.mocked(useAppStore);

describe('SyncModeChoiceModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeState = createStoreState();
    mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
      (selector ? selector(storeState) : storeState)) as unknown as typeof useAppStore);
  });

  it('saves syncMode, closes modal, and triggers stars-only sync when choosing starred repositories only', async () => {
    const user = userEvent.setup();
    render(<SyncModeChoiceModal />);

    await user.click(screen.getByRole('button', { name: /Starred repositories only/ }));

    expect(storeState.setSyncMode).toHaveBeenCalledWith('stars');
    expect(storeState.setSyncModeConfigured).toHaveBeenCalledWith(true);
    expect(syncStarsMock).toHaveBeenCalledTimes(1);
    expect(syncStarsMock).toHaveBeenCalledWith('stars-only');
  });

  it('saves syncMode, closes modal, and triggers stars-and-lists sync when choosing starred repositories and GitHub Lists', async () => {
    const user = userEvent.setup();
    render(<SyncModeChoiceModal />);

    await user.click(screen.getByRole('button', { name: /Starred repositories and GitHub Lists/ }));

    expect(storeState.setSyncMode).toHaveBeenCalledWith('stars-and-lists');
    expect(storeState.setSyncModeConfigured).toHaveBeenCalledWith(true);
    expect(syncStarsMock).toHaveBeenCalledTimes(1);
    expect(syncStarsMock).toHaveBeenCalledWith('stars-and-lists');
  });

  it('does not start auto-sync if isSyncingStars is already true', async () => {
    storeState.isSyncingStars = true;
    const user = userEvent.setup();
    render(<SyncModeChoiceModal />);

    await user.click(screen.getByRole('button', { name: /Starred repositories only/ }));

    expect(storeState.setSyncMode).toHaveBeenCalledWith('stars');
    expect(storeState.setSyncModeConfigured).toHaveBeenCalledWith(true);
    expect(syncStarsMock).not.toHaveBeenCalled();
  });

  it('does not start auto-sync if githubToken is missing', async () => {
    storeState.githubToken = null;
    const user = userEvent.setup();
    render(<SyncModeChoiceModal />);

    await user.click(screen.getByRole('button', { name: /Starred repositories only/ }));

    expect(storeState.setSyncMode).toHaveBeenCalledWith('stars');
    expect(storeState.setSyncModeConfigured).toHaveBeenCalledWith(true);
    expect(syncStarsMock).not.toHaveBeenCalled();
  });

  it('allows dismissing with Escape, defaulting to stars scope without triggering sync', async () => {
    const user = userEvent.setup();
    render(<SyncModeChoiceModal />);

    await user.keyboard('{Escape}');

    expect(storeState.setSyncMode).toHaveBeenCalledWith('stars');
    expect(storeState.setSyncModeConfigured).toHaveBeenCalledWith(true);
    expect(syncStarsMock).not.toHaveBeenCalled();
  });

  it('allows dismissing with the close button, defaulting to stars scope', async () => {
    const user = userEvent.setup();
    render(<SyncModeChoiceModal />);

    await user.click(screen.getByRole('button', { name: 'Close' }));

    expect(storeState.setSyncMode).toHaveBeenCalledWith('stars');
    expect(storeState.setSyncModeConfigured).toHaveBeenCalledWith(true);
    expect(syncStarsMock).not.toHaveBeenCalled();
  });

  it('preserves existing stars-and-lists scope when dismissing Change scope', async () => {
    storeState.syncMode = 'stars-and-lists';
    const user = userEvent.setup();
    render(<SyncModeChoiceModal />);

    await user.keyboard('{Escape}');

    expect(storeState.setSyncMode).toHaveBeenCalledWith('stars-and-lists');
    expect(storeState.setSyncModeConfigured).toHaveBeenCalledWith(true);
    expect(syncStarsMock).not.toHaveBeenCalled();
  });

  it('uses plain first-run English copy with no returning-user or internal auto-lock jargon', () => {
    const combinedCopy = Object.values(enApp.syncModeChoiceModal).join(' ').toLowerCase();
    expect(combinedCopy).not.toContain('same as before');
    expect(combinedCopy).not.toContain('auto-lock');
    expect(combinedCopy).not.toContain('unlocked');
    expect(enApp.syncModeChoiceModal['starred-repos-only']).toBe('Starred repositories only');
    expect(enApp.syncModeChoiceModal['starred-repos-lists']).toBe('Starred repositories and GitHub Lists');
  });
});

import { describe, expect, it, beforeEach, vi } from 'vitest';

vi.unmock('../store/useAppStore');
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { GlobalCommandPalette } from './GlobalCommandPalette';
import { useAppStore } from '../store/useAppStore';
import { DialogProvider } from '../hooks/useDialog';

describe('GlobalCommandPalette', () => {
  beforeEach(() => {
    useAppStore.setState({
      currentView: 'repositories',
      themeMode: 'light',
      language: 'en',
      repositories: [
        {
          id: 42,
          name: 'astro',
          full_name: 'withastro/astro',
          description: 'The web framework for content-driven websites',
          html_url: 'https://github.com/withastro/astro',
          stargazers_count: 50000,
          forks: 2500,
          forks_count: 2500,
          language: 'TypeScript',
          topics: ['web'],
          created_at: '2021-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
          pushed_at: '2026-12-01T00:00:00Z',
          owner: { login: 'withastro', avatar_url: '' },
          custom_alias: 'DocsFramework',
        },
      ],
      gists: [],
      starredGists: [],
      smartViews: [],
    });
  });

  it('opens on Ctrl+K, filters by query, and switches theme via keyboard Enter', () => {
    render(
      <DialogProvider>
        <GlobalCommandPalette />
      </DialogProvider>,
    );

    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
    const input = screen.getByRole('combobox');
    expect(input).toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'Dark' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(useAppStore.getState().themeMode).toBe('dark');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('does not open on Ctrl+K when another blocking modal dialog is already open', () => {
    const blockingDialog = document.createElement('div');
    blockingDialog.setAttribute('role', 'dialog');
    blockingDialog.setAttribute('data-state', 'open');
    document.body.appendChild(blockingDialog);

    try {
      render(
        <DialogProvider>
          <GlobalCommandPalette />
        </DialogProvider>,
      );
      fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    } finally {
      blockingDialog.remove();
    }
  });

  it('works without DialogProvider and resets stale filters when jumping to a repository', async () => {
    useAppStore.setState({
      searchFilters: {
        query: 'old',
        tags: ['legacy'],
        languages: ['Rust'],
        platforms: ['linux'],
        licenses: ['MIT'],
        minStars: 500,
        sortBy: 'stars',
        sortOrder: 'desc',
      },
    });

    render(<GlobalCommandPalette />);
    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'withastro/astro' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => {
      const filters = useAppStore.getState().searchFilters;
      expect(filters.query).toBe('withastro/astro');
      expect(filters.languages).toEqual([]);
      expect(filters.tags).toEqual([]);
      expect(filters.minStars).toBeUndefined();
    });
  });
});

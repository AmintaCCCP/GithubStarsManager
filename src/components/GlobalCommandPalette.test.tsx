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

  it('focuses the borderless search input, exposes combobox ARIA attributes, and supports keyboard navigation wrap-around', async () => {
    render(
      <DialogProvider>
        <GlobalCommandPalette />
      </DialogProvider>,
    );

    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });

    const input = screen.getByRole('combobox');
    const listbox = screen.getByRole('listbox');
    const options = screen.getAllByRole('option');

    expect(input).toHaveAttribute('data-command-palette-input', 'true');
    expect(input).toHaveAttribute('aria-expanded', 'true');
    expect(input).toHaveAttribute('aria-controls', listbox.id);
    expect(input).toHaveAttribute('aria-activedescendant', options[0].id);
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    expect(options[0]).toHaveAttribute('tabindex', '-1');

    await waitFor(() => {
      expect(input).toHaveFocus();
    });

    // ArrowDown advances active option
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input).toHaveAttribute('aria-activedescendant', options[1].id);
    expect(options[1]).toHaveAttribute('aria-selected', 'true');
    expect(options[0]).toHaveAttribute('aria-selected', 'false');

    // ArrowUp returns to first, then wraps around to last option
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    const lastOption = options[options.length - 1];
    expect(input).toHaveAttribute('aria-activedescendant', lastOption.id);
    expect(lastOption).toHaveAttribute('aria-selected', 'true');
  });

  it('shows a trailing clear button when query is non-empty and refocuses input on clear', () => {
    render(
      <DialogProvider>
        <GlobalCommandPalette />
      </DialogProvider>,
    );

    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
    const input = screen.getByRole('combobox');

    expect(screen.queryByRole('button', { name: 'Clear search' })).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'astro' } });
    expect(screen.getByText('50.0K')).toBeInTheDocument();
    expect(screen.getByText('DocsFramework')).toBeInTheDocument();

    const clearBtn = screen.getByRole('button', { name: 'Clear search' });
    fireEvent.click(clearBtn);

    expect(input).toHaveValue('');
    expect(input).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Clear search' })).not.toBeInTheDocument();
  });

  it('renders a helpful empty state with a clear action outside role="listbox" when no commands match', () => {
    render(
      <DialogProvider>
        <GlobalCommandPalette />
      </DialogProvider>,
    );

    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
    const input = screen.getByRole('combobox');

    fireEvent.change(input, { target: { value: 'nonexistent-query-xyz' } });

    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(input).toHaveAttribute('aria-expanded', 'false');
    expect(input).not.toHaveAttribute('aria-controls');
    expect(input).not.toHaveAttribute('aria-activedescendant');

    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('No matching commands or items');
    expect(status).toHaveTextContent('Try a different keyword or clear the search filter');

    const clearButtons = screen.getAllByRole('button', { name: 'Clear search' });
    expect(clearButtons.length).toBeGreaterThanOrEqual(2);
    const emptyClearButton = clearButtons[clearButtons.length - 1];
    expect(emptyClearButton.closest('[role="listbox"]')).toBeNull();
    expect(emptyClearButton.closest('[role="status"]')).toBeNull();

    fireEvent.click(emptyClearButton);
    expect(input).toHaveValue('');
    expect(input).toHaveFocus();
    const listbox = screen.getByRole('listbox');
    expect(input).toHaveAttribute('aria-expanded', 'true');
    expect(input).toHaveAttribute('aria-controls', listbox.id);
    expect(screen.getAllByRole('option').length).toBeGreaterThan(0);
  });
});

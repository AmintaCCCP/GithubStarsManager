import { describe, expect, it } from 'vitest';
import type { Category, Repository } from '../../types';
import {
  filterAndGroupCommands,
  scoreCommandMatch,
  type CommandPaletteItem,
} from '../command-palette/application/commandRegistry';
import {
  countAllSmartViewMatches,
  countSmartViewMatches,
  createSmartViewRecord,
  isSmartViewModified,
} from './application/smartViews';
import { initialSearchFilters } from '../../store/schema';

const sampleCategories: Category[] = [
  { id: 'all', name: 'All', icon: 'folder', keywords: [] },
  { id: 'cat-rust', name: 'Rust', icon: 'code', keywords: ['rust'] },
];

const sampleRepos: Repository[] = [
  {
    id: 1,
    name: 'ripgrep',
    full_name: 'BurntSushi/ripgrep',
    description: 'Fast search tool in Rust',
    html_url: 'https://github.com/BurntSushi/ripgrep',
    stargazers_count: 45000,
    forks: 2000,
    forks_count: 2000,
    language: 'Rust',
    topics: ['rust', 'search'],
    created_at: '2020-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    pushed_at: '2026-12-01T00:00:00Z',
    owner: { login: 'BurntSushi', avatar_url: '' },
  },
  {
    id: 2,
    name: 'vite',
    full_name: 'vitejs/vite',
    description: 'Next generation frontend tooling',
    html_url: 'https://github.com/vitejs/vite',
    stargazers_count: 70000,
    forks: 6000,
    forks_count: 6000,
    language: 'TypeScript',
    topics: ['frontend', 'bundler'],
    created_at: '2020-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    pushed_at: '2026-12-01T00:00:00Z',
    owner: { login: 'vitejs', avatar_url: '' },
  },
];

describe('Feature 3: Command Registry & Smart Views', () => {
  it('scores and groups commands deterministically by fuzzy match', () => {
    const items: CommandPaletteItem[] = [
      {
        id: 'action:sync',
        group: 'actions',
        title: 'Sync starred repositories',
        icon: 'sync',
        keywords: ['sync', 'github'],
      },
      {
        id: 'repo:1',
        group: 'repositories',
        title: 'BurntSushi/ripgrep',
        subtitle: 'Fast search tool in Rust',
        icon: 'repo',
        keywords: ['rust', 'cli'],
      },
      {
        id: 'nav:settings',
        group: 'navigation',
        title: 'Settings',
        icon: 'settings',
        keywords: ['preferences'],
      },
    ];

    expect(scoreCommandMatch(items[1], 'ripgrep')).toBeGreaterThan(0);
    expect(scoreCommandMatch(items[0], 'ripgrep')).toBe(0);

    const grouped = filterAndGroupCommands(items, 'ripgrep');
    expect(grouped).toHaveLength(1);
    expect(grouped[0].id).toBe('repositories');
    expect(grouped[0].items[0].id).toBe('repo:1');

    const emptyQueryGroups = filterAndGroupCommands(items, '');
    expect(emptyQueryGroups.map((g) => g.id)).toEqual(['actions', 'navigation', 'repositories']);
  });

  it('creates smart views, detects filter modifications, and computes live match counts', () => {
    const baseFilters = {
      ...initialSearchFilters,
      languages: ['Rust'],
    };
    const view = createSmartViewRecord({
      name: 'Rust Tools',
      icon: 'code',
      categoryId: 'all',
      filters: baseFilters,
    });

    expect(view.name).toBe('Rust Tools');
    expect(isSmartViewModified(view, baseFilters, 'all')).toBe(false);
    expect(isSmartViewModified(view, { ...baseFilters, query: 'grep' }, 'all')).toBe(true);
    expect(isSmartViewModified(view, baseFilters, 'cat-rust')).toBe(true);

    const count = countSmartViewMatches(view, {
      repositories: sampleRepos,
      allCategories: sampleCategories,
    });
    expect(count).toBe(1);

    const view2 = createSmartViewRecord({
      name: 'All Repos',
      icon: 'bookmark',
      categoryId: 'all',
      filters: initialSearchFilters,
    });
    const batchCounts = countAllSmartViewMatches([view, view2], {
      repositories: sampleRepos,
      allCategories: sampleCategories,
    });
    expect(batchCounts.get(view.id)).toBe(count);
    expect(batchCounts.get(view2.id)).toBe(
      countSmartViewMatches(view2, {
        repositories: sampleRepos,
        allCategories: sampleCategories,
      }),
    );
  });
});

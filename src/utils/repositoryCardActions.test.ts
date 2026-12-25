import { describe, expect, it } from 'vitest';
import { normalizeRepositoryCardActions, resolveRepositoryUrl } from './repositoryCardActions';
import { REPOSITORY_CARD_ACTION_IDS } from '../types/repositoryCardActions';

describe('normalizeRepositoryCardActions', () => {
  it('keeps a valid custom order and visibility while restoring missing actions', () => {
    const result = normalizeRepositoryCardActions([
      { id: 'github', visible: false },
      { id: 'edit', visible: true },
      { id: 'github', visible: true },
      { id: 'unknown', visible: true },
    ]);

    expect(result.slice(0, 2)).toEqual([
      { id: 'github', visible: false },
      { id: 'edit', visible: true },
    ]);
    expect(result.map((item) => item.id)).toHaveLength(REPOSITORY_CARD_ACTION_IDS.length);
    expect(new Set(result.map((item) => item.id)).size).toBe(REPOSITORY_CARD_ACTION_IDS.length);
  });

  it('falls back to the default visible subset (analyze, ask, github) when no preference exists', () => {
    const defaults = normalizeRepositoryCardActions(undefined);
    expect(defaults.map((item) => item.id)).toEqual(REPOSITORY_CARD_ACTION_IDS);
    expect(defaults.filter((item) => item.visible).map((item) => item.id)).toEqual([
      'analyze',
      'ask',
      'github',
    ]);
  });

  it('auto-backfills copyLink and findSimilar with visible: false for legacy user configs', () => {
    const legacyConfig = [
      { id: 'edit', visible: true },
      { id: 'github', visible: false },
      { id: 'analyze', visible: true },
      { id: 'ask', visible: false },
      { id: 'subscribe', visible: true },
      { id: 'releases', visible: false },
      { id: 'docs', visible: false },
      { id: 'plugin:com.example.insights:view-insights', visible: true },
    ];

    const normalized = normalizeRepositoryCardActions(legacyConfig, [
      { pluginId: 'com.example.insights', id: 'view-insights' },
    ]);

    expect(normalized).toEqual([
      ...legacyConfig,
      { id: 'copyLink', visible: false },
      { id: 'findSimilar', visible: false },
    ]);
  });
});

describe('resolveRepositoryUrl', () => {
  it('prefers trimmed html_url when present', () => {
    expect(
      resolveRepositoryUrl({
        html_url: '  https://github.com/owner/custom-repo  ',
        full_name: 'owner/other-repo',
      }),
    ).toBe('https://github.com/owner/custom-repo');
  });

  it('falls back to https://github.com/${full_name} when html_url is missing or blank', () => {
    expect(
      resolveRepositoryUrl({
        html_url: '',
        full_name: 'owner/example-repository',
      }),
    ).toBe('https://github.com/owner/example-repository');

    expect(
      resolveRepositoryUrl({
        html_url: '   ',
        full_name: '/owner/example-repository/',
      }),
    ).toBe('https://github.com/owner/example-repository');
  });

  it('returns empty string when both html_url and full_name are missing', () => {
    expect(resolveRepositoryUrl({ html_url: '', full_name: '' })).toBe('');
  });
});

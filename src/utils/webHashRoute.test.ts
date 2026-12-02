import { describe, expect, it } from 'vitest';
import { formatWebHashRoute, parseWebHashRoute } from './webHashRoute';

describe('webHashRoute utilities', () => {
  it('parses primary navigation views and aliases', () => {
    expect(parseWebHashRoute('#/repos')).toEqual({ view: 'repositories' });
    expect(parseWebHashRoute('#/repositories')).toEqual({ view: 'repositories' });
    expect(parseWebHashRoute('#/gists')).toEqual({ view: 'gists' });
    expect(parseWebHashRoute('#/releases')).toEqual({ view: 'releases' });
    expect(parseWebHashRoute('#/forks')).toEqual({ view: 'forks' });
    expect(parseWebHashRoute('#/discovery')).toEqual({ view: 'subscription' });
    expect(parseWebHashRoute('#/subscription')).toEqual({ view: 'subscription' });
    expect(parseWebHashRoute('#/settings')).toEqual({ view: 'settings' });
  });

  it('parses optional query parameters and omits defaults', () => {
    expect(parseWebHashRoute('#/repos?category=ai')).toEqual({
      view: 'repositories',
      category: 'ai',
    });
    expect(parseWebHashRoute('#/repos?category=all')).toEqual({
      view: 'repositories',
    });
    expect(parseWebHashRoute('#/settings?tab=ai')).toEqual({
      view: 'settings',
      settingsTab: 'ai',
    });
    expect(parseWebHashRoute('#/settings?tab=general')).toEqual({
      view: 'settings',
    });
    expect(parseWebHashRoute('#/settings?tab=unknown-tab')).toEqual({
      view: 'settings',
    });
  });

  it('returns null for empty, unknown, or Object.prototype property hashes', () => {
    expect(parseWebHashRoute('')).toBeNull();
    expect(parseWebHashRoute('#')).toBeNull();
    expect(parseWebHashRoute('#/')).toBeNull();
    expect(parseWebHashRoute('#/nonexistent')).toBeNull();
    expect(parseWebHashRoute('#/constructor')).toBeNull();
    expect(parseWebHashRoute('#/toString')).toBeNull();
    expect(parseWebHashRoute('#/__proto__')).toBeNull();
    expect(parseWebHashRoute('#/valueOf')).toBeNull();
  });

  it('formats canonical hash routes and omits default query params', () => {
    expect(formatWebHashRoute({ view: 'repositories' })).toBe('#/repos');
    expect(formatWebHashRoute({ view: 'repositories', category: 'all' })).toBe('#/repos');
    expect(formatWebHashRoute({ view: 'repositories', category: 'frontend' })).toBe('#/repos?category=frontend');
    expect(formatWebHashRoute({ view: 'subscription' })).toBe('#/discovery');
    expect(formatWebHashRoute({ view: 'settings', settingsTab: 'general' })).toBe('#/settings');
    expect(formatWebHashRoute({ view: 'settings', settingsTab: 'ai' })).toBe('#/settings?tab=ai');
  });
});

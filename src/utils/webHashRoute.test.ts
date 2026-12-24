import { describe, expect, it } from 'vitest';
import { formatWebHashRoute, parseWebHashRoute, resolveSettingsTabTarget } from './webHashRoute';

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
    expect(formatWebHashRoute({ view: 'repositories', category: 'frontend' })).toBe(
      '#/repos?category=frontend',
    );
    expect(formatWebHashRoute({ view: 'subscription' })).toBe('#/discovery');
    expect(formatWebHashRoute({ view: 'settings', settingsTab: 'general' })).toBe('#/settings');
    expect(formatWebHashRoute({ view: 'settings', settingsTab: 'ai' })).toBe('#/settings?tab=ai');
    expect(formatWebHashRoute({ view: 'settings', settingsTab: 'syncData' })).toBe(
      '#/settings?tab=syncData',
    );
  });

  it('resolves legacy and consolidated settings tab IDs to parent section and sub-section', () => {
    expect(parseWebHashRoute('#/settings?tab=syncData')).toEqual({
      view: 'settings',
      settingsTab: 'syncData',
    });
    expect(resolveSettingsTabTarget('starSync')).toEqual({
      section: 'syncData',
      subTab: 'starSync',
    });
    expect(resolveSettingsTabTarget('syncData')).toEqual({
      section: 'syncData',
      subTab: 'starSync',
    });
    expect(resolveSettingsTabTarget('backup')).toEqual({ section: 'syncData', subTab: 'backup' });
    expect(resolveSettingsTabTarget('data')).toEqual({ section: 'syncData', subTab: 'data' });
    expect(resolveSettingsTabTarget('webdav')).toEqual({ section: 'webdav', subTab: 'webdav' });
    expect(resolveSettingsTabTarget('backend')).toEqual({ section: 'webdav', subTab: 'backend' });
    expect(resolveSettingsTabTarget('ai')).toEqual({ section: 'aiSearch', subTab: 'ai' });
    expect(resolveSettingsTabTarget('vectorSearch')).toEqual({
      section: 'aiSearch',
      subTab: 'vectorSearch',
    });
    expect(resolveSettingsTabTarget('category')).toEqual({
      section: 'workspace',
      subTab: 'category',
    });
    expect(resolveSettingsTabTarget('menu')).toEqual({ section: 'workspace', subTab: 'menu' });
    expect(parseWebHashRoute('#/settings?tab=network')).toEqual({
      view: 'settings',
      settingsTab: 'network',
    });
    expect(parseWebHashRoute('#/settings?tab=logs')).toEqual({
      view: 'settings',
      settingsTab: 'logs',
    });
    expect(resolveSettingsTabTarget('diagnostics')).toEqual({ section: 'diagnostics' });
    expect(resolveSettingsTabTarget('logs')).toEqual({ section: 'diagnostics' });
    expect(resolveSettingsTabTarget('network')).toEqual({ section: 'network' });
    expect(resolveSettingsTabTarget('mcp')).toEqual({ section: 'extensions', subTab: 'mcp' });
    expect(resolveSettingsTabTarget('plugins')).toEqual({
      section: 'extensions',
      subTab: 'plugins',
    });
    expect(resolveSettingsTabTarget('general')).toEqual({ section: 'general' });
  });
});

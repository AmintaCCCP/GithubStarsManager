import { describe, expect, it } from 'vitest';
import { makeT } from '../../i18n/useT';
import {
  buildSettingsSearchIndex,
  filterSettingsSearchEntries,
  type SettingsSearchEntry,
} from './settingsSearchIndex';

describe('settingsSearchIndex', () => {
  it('matches all 14 high-frequency EN and ZH keywords to expected sections', () => {
    const zhItems = buildSettingsSearchIndex({
      t: makeT('zh', 'app'),
      showNetwork: true,
      showMcp: true,
      showPlugins: true,
    });
    const enItems = buildSettingsSearchIndex({
      t: makeT('en', 'app'),
      showNetwork: true,
      showMcp: true,
      showPlugins: true,
    });

    const cases: Array<{
      query: string;
      items: SettingsSearchEntry[];
      expectedSection: string;
    }> = [
      { query: 'quick', items: enItems, expectedSection: 'appearance' },
      { query: 'preset', items: enItems, expectedSection: 'appearance' },
      { query: 'density', items: enItems, expectedSection: 'appearance' },
      { query: 'motion', items: enItems, expectedSection: 'appearance' },
      { query: 'chat', items: enItems, expectedSection: 'aiSearch' },
      { query: 'conversation', items: enItems, expectedSection: 'aiSearch' },
      { query: 'retention', items: enItems, expectedSection: 'aiSearch' },
      { query: '快捷', items: zhItems, expectedSection: 'appearance' },
      { query: '预设', items: zhItems, expectedSection: 'appearance' },
      { query: '密度', items: zhItems, expectedSection: 'appearance' },
      { query: '动效', items: zhItems, expectedSection: 'appearance' },
      { query: '问答', items: zhItems, expectedSection: 'aiSearch' },
      { query: '对话', items: zhItems, expectedSection: 'aiSearch' },
      { query: '卡片', items: zhItems, expectedSection: 'appearance' },
    ];

    for (const testCase of cases) {
      const results = filterSettingsSearchEntries(testCase.items, testCase.query);
      expect(results.length, `Expected matches for "${testCase.query}"`).toBeGreaterThan(0);
      expect(
        results.some((item) => item.section === testCase.expectedSection),
        `Expected "${testCase.query}" to match section "${testCase.expectedSection}"`,
      ).toBe(true);
    }
  });

  it('respects showNetwork, showMcp, and showPlugins visibility flags', () => {
    const baseItems = buildSettingsSearchIndex({
      t: makeT('en', 'app'),
      showNetwork: false,
      showMcp: false,
      showPlugins: false,
    });
    expect(filterSettingsSearchEntries(baseItems, 'proxy')).toHaveLength(0);
    expect(filterSettingsSearchEntries(baseItems, 'mcp')).toHaveLength(0);
    expect(filterSettingsSearchEntries(baseItems, 'plugin')).toHaveLength(0);

    const allItems = buildSettingsSearchIndex({
      t: makeT('en', 'app'),
      showNetwork: true,
      showMcp: true,
      showPlugins: true,
    });
    expect(
      filterSettingsSearchEntries(allItems, 'proxy').some((item) => item.section === 'network'),
    ).toBe(true);
    expect(
      filterSettingsSearchEntries(allItems, 'mcp').some((item) => item.section === 'extensions'),
    ).toBe(true);
    expect(
      filterSettingsSearchEntries(allItems, 'plugin').some((item) => item.section === 'extensions'),
    ).toBe(true);
  });
});

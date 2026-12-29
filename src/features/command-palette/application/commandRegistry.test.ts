import { describe, expect, it } from 'vitest';
import {
  filterAndGroupCommands,
  indexCommandPaletteItems,
  scoreCommandMatch,
  type CommandPaletteItem,
} from './commandRegistry';

function makeItems(count: number): CommandPaletteItem[] {
  const items: CommandPaletteItem[] = [];
  for (let i = 0; i < count; i += 1) {
    items.push({
      id: `repo-${i}`,
      group: 'repositories',
      title: i % 5 === 0 ? `react-tool-${i}` : `acme/lib-${i}`,
      subtitle: i % 3 === 0 ? 'Fast React utility library' : 'General purpose package',
      keywords: i % 4 === 0 ? ['react', 'ui'] : ['misc'],
      icon: 'code',
      priorityPenalty: i % 2,
    });
  }
  return items;
}

describe('commandRegistry pre-indexing and bounded Top-K ranking', () => {
  it('matches reference full-sort order for both empty and multi-token queries', () => {
    const rawItems = makeItems(80);
    const indexedItems = indexCommandPaletteItems(rawItems);
    const limitPerGroup = { repositories: 8 };

    for (const query of ['', 'react', 'react util', 'lib-1']) {
      const grouped = filterAndGroupCommands(indexedItems, query, limitPerGroup);
      const gotIds = grouped[0]?.items.map((item) => item.id) ?? [];

      // Reference full-sort implementation matching commandRegistry semantics
      const reference = rawItems
        .map((item, order) => {
          const score = scoreCommandMatch(item, query);
          const penalty = item.priorityPenalty ?? 0;
          return { item, score, penalty, effectiveScore: score - penalty * 5, order };
        })
        .filter((entry) => entry.score >= 0)
        .sort((a, b) =>
          query.trim() === ''
            ? a.penalty - b.penalty || a.order - b.order
            : b.effectiveScore - a.effectiveScore || a.item.title.localeCompare(b.item.title),
        )
        .slice(0, 8)
        .map((entry) => entry.item.id);

      expect(gotIds).toEqual(reference);
    }
  });
});

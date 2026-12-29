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
          return { item, score, penalty, effectiveScore: score - penalty, order };
        })
        .filter((entry) => entry.score > 0)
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

  it('ranks competing priorityPenalty items at the Top-K boundary using score - penalty', () => {
    const rawItems: CommandPaletteItem[] = [
      {
        id: 'title-pen-3',
        group: 'repositories',
        title: 'my-react-app',
        icon: 'code',
        priorityPenalty: 3, // title includes 'react' => 75 - 3 = 72
      },
      {
        id: 'badge-pen-0',
        group: 'repositories',
        title: 'other-project',
        badge: 'react',
        icon: 'code',
        priorityPenalty: 0, // badge includes 'react' => 68 - 0 = 68
      },
      {
        id: 'title-pen-4',
        group: 'repositories',
        title: 'z-react-kit',
        icon: 'code',
        priorityPenalty: 4, // title includes 'react' => 75 - 4 = 71
      },
      {
        id: 'title-pen-8',
        group: 'repositories',
        title: 'a-react-core',
        icon: 'code',
        priorityPenalty: 8, // title includes 'react' => 75 - 8 = 67
      },
    ];

    const grouped = filterAndGroupCommands(indexCommandPaletteItems(rawItems), 'react', {
      repositories: 3,
    });
    expect(grouped[0]?.items.map((item) => item.id)).toEqual([
      'title-pen-3',
      'title-pen-4',
      'badge-pen-0',
    ]);
  });

  it('omits groups when no items match the query', () => {
    const indexedItems = indexCommandPaletteItems(makeItems(20));
    const grouped = filterAndGroupCommands(indexedItems, 'nonexistent-query-xyz', {
      repositories: 8,
    });
    expect(grouped).toEqual([]);
  });
});

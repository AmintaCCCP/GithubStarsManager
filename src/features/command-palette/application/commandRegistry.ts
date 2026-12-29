export type CommandPaletteGroupId =
  'actions' | 'smart-views' | 'navigation' | 'repositories' | 'gists';

export interface CommandPaletteCopyAction {
  kind: 'gist-code' | 'repo-url';
  labelKey: string;
}

export interface CommandPaletteStatusBadge {
  label: string;
  tone: 'warning' | 'neutral' | 'success';
}

export interface CommandPaletteLocalCloneInfo {
  repoFullName: string;
  path: string;
  branch: string | null;
}

export interface CommandPaletteItem {
  id: string;
  group: CommandPaletteGroupId;
  title: string;
  subtitle?: string;
  badge?: string;
  statusBadge?: CommandPaletteStatusBadge;
  meta?: string;
  keywords?: string[];
  icon: string;
  shortcut?: string;
  copyAction?: CommandPaletteCopyAction;
  enterHintKey?: string;
  priorityPenalty?: number;
  localClone?: CommandPaletteLocalCloneInfo;
  repoFullName?: string;
  repoHtmlUrl?: string;
}

export interface CommandPaletteSearchIndex {
  title: string;
  subtitle: string;
  badge: string;
  keywords: string;
  combined: string;
}

export interface IndexedCommandPaletteItem extends CommandPaletteItem {
  __searchIndex?: CommandPaletteSearchIndex;
}

export interface CommandPaletteGroup {
  id: CommandPaletteGroupId;
  items: CommandPaletteItem[];
}

const GROUP_ORDER: readonly CommandPaletteGroupId[] = [
  'actions',
  'smart-views',
  'navigation',
  'repositories',
  'gists',
];

const DEFAULT_GROUP_LIMITS: Record<CommandPaletteGroupId, number> = {
  actions: 8,
  'smart-views': 6,
  navigation: 8,
  repositories: 8,
  gists: 5,
};

function buildSearchIndex(item: CommandPaletteItem): CommandPaletteSearchIndex {
  const title = item.title.toLowerCase();
  const subtitle = (item.subtitle || '').toLowerCase();
  const badge = (item.badge || '').toLowerCase();
  const keywords = (item.keywords || []).join(' ').toLowerCase();
  const combined = `${title} ${subtitle} ${badge} ${keywords}`;
  return { title, subtitle, badge, keywords, combined };
}

/**
 * Precomputes lowercased search fields once when command items are constructed,
 * avoiding per-keystroke string allocations across thousands of repositories.
 */
export function indexCommandPaletteItem(item: CommandPaletteItem): IndexedCommandPaletteItem {
  return {
    ...item,
    __searchIndex: buildSearchIndex(item),
  };
}

export function indexCommandPaletteItems(
  items: readonly CommandPaletteItem[],
): IndexedCommandPaletteItem[] {
  return items.map(indexCommandPaletteItem);
}

/**
 * Computes a deterministic fuzzy match score (0 = no match, higher = better match).
 */
export function scoreCommandMatch(
  item: CommandPaletteItem | IndexedCommandPaletteItem,
  normalizedQuery: string,
  queryTokens?: readonly string[],
): number {
  if (!normalizedQuery) return 1;

  const index =
    '__searchIndex' in item && item.__searchIndex ? item.__searchIndex : buildSearchIndex(item);
  const { title, subtitle, badge, keywords, combined } = index;

  if (title === normalizedQuery) return 120;
  if (title.startsWith(normalizedQuery)) return 95;
  if (title.includes(normalizedQuery)) return 75;
  if (badge && badge.includes(normalizedQuery)) return 68;

  const tokens = queryTokens ?? normalizedQuery.split(/\s+/).filter(Boolean);
  if (tokens.length > 1) {
    if (!tokens.every((token) => combined.includes(token))) {
      return 0;
    }
    let score = 50;
    for (const token of tokens) {
      if (title.includes(token)) score += 12;
      else if (badge.includes(token)) score += 8;
      else if (subtitle.includes(token)) score += 5;
      else score += 3;
    }
    return score;
  }

  if (subtitle.includes(normalizedQuery)) return 55;
  if (keywords.includes(normalizedQuery)) return 45;

  // Lightweight subsequence match on title for fast keyboard abbreviations (e.g., "rk" -> "redux-toolkit")
  let qi = 0;
  for (let ti = 0; ti < title.length && qi < normalizedQuery.length; ti += 1) {
    if (title[ti] === normalizedQuery[qi]) qi += 1;
  }
  if (qi === normalizedQuery.length && normalizedQuery.length >= 2) {
    return 25;
  }

  return 0;
}

interface ScoredEntry {
  item: CommandPaletteItem;
  effectiveScore: number;
  penalty: number;
  order: number;
}

function compareNonEmptyQueryEntries(a: ScoredEntry, b: ScoredEntry): number {
  if (b.effectiveScore !== a.effectiveScore) {
    return b.effectiveScore - a.effectiveScore;
  }
  return a.item.title.localeCompare(b.item.title);
}

function compareEmptyQueryEntries(a: ScoredEntry, b: ScoredEntry): number {
  if (a.penalty !== b.penalty) {
    return a.penalty - b.penalty;
  }
  return a.order - b.order;
}

function insertTopK(
  bucket: ScoredEntry[],
  candidate: ScoredEntry,
  maxItems: number,
  comparator: (a: ScoredEntry, b: ScoredEntry) => number,
): void {
  if (maxItems <= 0) return;
  if (bucket.length === maxItems && comparator(candidate, bucket[maxItems - 1]) >= 0) {
    return;
  }
  let insertAt = bucket.length;
  while (insertAt > 0 && comparator(candidate, bucket[insertAt - 1]) < 0) {
    insertAt -= 1;
  }
  if (bucket.length < maxItems) {
    bucket.splice(insertAt, 0, candidate);
  } else {
    bucket.splice(insertAt, 0, candidate);
    bucket.pop();
  }
}

/**
 * Filters and groups command palette items by relevance using bounded Top-K selection per group
 * while preserving predictable group ordering.
 */
export function filterAndGroupCommands(
  items: readonly (CommandPaletteItem | IndexedCommandPaletteItem)[],
  query: string,
  limits: Partial<Record<CommandPaletteGroupId, number>> = {},
): CommandPaletteGroup[] {
  const normalizedQuery = query.trim().toLowerCase();
  const queryTokens = normalizedQuery ? normalizedQuery.split(/\s+/).filter(Boolean) : [];
  const buckets = new Map<CommandPaletteGroupId, ScoredEntry[]>();
  const maxByGroup = new Map<CommandPaletteGroupId, number>();

  for (const groupId of GROUP_ORDER) {
    buckets.set(groupId, []);
    maxByGroup.set(groupId, limits[groupId] ?? DEFAULT_GROUP_LIMITS[groupId]);
  }

  let order = 0;
  for (const item of items) {
    const bucket = buckets.get(item.group);
    if (!bucket) continue;
    const maxItems = maxByGroup.get(item.group) ?? 0;
    if (maxItems <= 0) continue;

    const penalty = item.priorityPenalty ?? 0;

    if (!normalizedQuery) {
      // Fast path on empty query: once K zero-penalty (or lower) items are collected,
      // any later item with >= worst penalty cannot displace existing items.
      if (bucket.length === maxItems && penalty >= bucket[maxItems - 1].penalty) {
        order += 1;
        continue;
      }
      insertTopK(
        bucket,
        { item, effectiveScore: 1 - penalty, penalty, order },
        maxItems,
        compareEmptyQueryEntries,
      );
      order += 1;
      continue;
    }

    const score = scoreCommandMatch(item, normalizedQuery, queryTokens);
    if (score <= 0) continue;
    const effectiveScore = score - penalty;
    insertTopK(
      bucket,
      { item, effectiveScore, penalty, order },
      maxItems,
      compareNonEmptyQueryEntries,
    );
    order += 1;
  }

  const groups: CommandPaletteGroup[] = [];
  for (const groupId of GROUP_ORDER) {
    const entries = buckets.get(groupId) ?? [];
    if (entries.length === 0) continue;
    groups.push({
      id: groupId,
      items: entries.map((entry) => entry.item),
    });
  }

  return groups;
}

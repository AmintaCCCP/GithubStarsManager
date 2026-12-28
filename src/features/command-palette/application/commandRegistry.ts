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

/**
 * Computes a deterministic fuzzy match score (0 = no match, higher = better match).
 */
export function scoreCommandMatch(item: CommandPaletteItem, normalizedQuery: string): number {
  if (!normalizedQuery) return 1;

  const title = item.title.toLowerCase();
  const subtitle = (item.subtitle || '').toLowerCase();
  const badge = (item.badge || '').toLowerCase();
  const keywords = (item.keywords || []).join(' ').toLowerCase();
  const combined = `${title} ${subtitle} ${badge} ${keywords}`;

  if (title === normalizedQuery) return 120;
  if (title.startsWith(normalizedQuery)) return 95;
  if (title.includes(normalizedQuery)) return 75;
  if (badge && badge.includes(normalizedQuery)) return 68;

  const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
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

/**
 * Filters and groups command palette items by relevance while preserving predictable group ordering.
 */
export function filterAndGroupCommands(
  items: readonly CommandPaletteItem[],
  query: string,
  limits: Partial<Record<CommandPaletteGroupId, number>> = {},
): CommandPaletteGroup[] {
  const normalizedQuery = query.trim().toLowerCase();
  const buckets = new Map<
    CommandPaletteGroupId,
    Array<{ item: CommandPaletteItem; score: number }>
  >();

  for (const groupId of GROUP_ORDER) {
    buckets.set(groupId, []);
  }

  for (const item of items) {
    const score = scoreCommandMatch(item, normalizedQuery);
    if (score <= 0) continue;
    buckets.get(item.group)?.push({ item, score });
  }

  const groups: CommandPaletteGroup[] = [];
  for (const groupId of GROUP_ORDER) {
    const entries = buckets.get(groupId) ?? [];
    if (entries.length === 0) continue;
    if (normalizedQuery) {
      entries.sort(
        (a, b) =>
          b.score - (b.item.priorityPenalty ?? 0) - (a.score - (a.item.priorityPenalty ?? 0)) ||
          a.item.title.localeCompare(b.item.title),
      );
    } else {
      entries.sort((a, b) => (a.item.priorityPenalty ?? 0) - (b.item.priorityPenalty ?? 0));
    }
    const maxItems = limits[groupId] ?? DEFAULT_GROUP_LIMITS[groupId];
    groups.push({
      id: groupId,
      items: entries.slice(0, maxItems).map((entry) => entry.item),
    });
  }

  return groups;
}

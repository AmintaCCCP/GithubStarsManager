const STORAGE_PREFIX = 'gsm:gist-tags:v1:';
const MAX_TAGS_PER_GIST = 30;
const MAX_TAG_LENGTH = 48;

export interface GistTagStorageSnapshot {
  customTagsMap: Record<string, string[]>;
  pinnedTags: string[];
}

const normalizeAccountScope = (accountKey: string | null | undefined): string => {
  const trimmed = typeof accountKey === 'string' ? accountKey.trim() : '';
  return trimmed || 'default';
};

const getStorageKey = (accountKey: string | null | undefined): string =>
  `${STORAGE_PREFIX}${normalizeAccountScope(accountKey)}`;

export const normalizeGistTag = (raw: string): string => {
  const cleaned = raw.trim().replace(/^#+/, '').trim();
  if (!cleaned) return '';
  return cleaned.slice(0, MAX_TAG_LENGTH);
};

const deduplicateTags = (tags: string[]): string[] => {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of tags) {
    const normalized = normalizeGistTag(raw);
    if (!normalized) continue;
    const lower = normalized.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    result.push(normalized);
    if (result.length >= MAX_TAGS_PER_GIST) break;
  }
  return result;
};

export const loadGistTagSnapshot = (
  accountKey: string | null | undefined,
): GistTagStorageSnapshot => {
  try {
    if (typeof localStorage === 'undefined') {
      return { customTagsMap: {}, pinnedTags: [] };
    }
    const raw = localStorage.getItem(getStorageKey(accountKey));
    if (!raw) return { customTagsMap: {}, pinnedTags: [] };
    const parsed = JSON.parse(raw) as Partial<GistTagStorageSnapshot>;
    const customTagsMap: Record<string, string[]> = {};
    if (
      parsed.customTagsMap &&
      typeof parsed.customTagsMap === 'object' &&
      !Array.isArray(parsed.customTagsMap)
    ) {
      for (const [gistId, tags] of Object.entries(parsed.customTagsMap)) {
        if (Array.isArray(tags)) {
          const clean = deduplicateTags(
            tags.filter((item): item is string => typeof item === 'string'),
          );
          if (clean.length > 0) {
            customTagsMap[gistId] = clean;
          }
        }
      }
    }
    const pinnedTags = Array.isArray(parsed.pinnedTags)
      ? deduplicateTags(
          parsed.pinnedTags.filter((item): item is string => typeof item === 'string'),
        )
      : [];
    return { customTagsMap, pinnedTags };
  } catch {
    return { customTagsMap: {}, pinnedTags: [] };
  }
};

export const saveGistTagSnapshot = (
  accountKey: string | null | undefined,
  snapshot: GistTagStorageSnapshot,
): void => {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(getStorageKey(accountKey), JSON.stringify(snapshot));
  } catch {
    // Ignore storage quota errors
  }
};

export const addCustomTagToGists = (
  accountKey: string | null | undefined,
  gistIds: string[],
  rawTag: string,
): GistTagStorageSnapshot => {
  const tag = normalizeGistTag(rawTag);
  const current = loadGistTagSnapshot(accountKey);
  if (!tag || gistIds.length === 0) return current;

  const nextMap = { ...current.customTagsMap };
  for (const gistId of gistIds) {
    const existing = nextMap[gistId] ?? [];
    nextMap[gistId] = deduplicateTags([...existing, tag]);
  }
  const next: GistTagStorageSnapshot = { ...current, customTagsMap: nextMap };
  saveGistTagSnapshot(accountKey, next);
  return next;
};

export const removeCustomTagFromGist = (
  accountKey: string | null | undefined,
  gistId: string,
  rawTag: string,
): GistTagStorageSnapshot => {
  const target = normalizeGistTag(rawTag).toLowerCase();
  const current = loadGistTagSnapshot(accountKey);
  if (!target || !current.customTagsMap[gistId]) return current;

  const filtered = current.customTagsMap[gistId].filter((item) => item.toLowerCase() !== target);
  const nextMap = { ...current.customTagsMap };
  if (filtered.length === 0) {
    delete nextMap[gistId];
  } else {
    nextMap[gistId] = filtered;
  }
  const next: GistTagStorageSnapshot = { ...current, customTagsMap: nextMap };
  saveGistTagSnapshot(accountKey, next);
  return next;
};

export const togglePinnedGistTagInStorage = (
  accountKey: string | null | undefined,
  rawTag: string,
): GistTagStorageSnapshot => {
  const tag = normalizeGistTag(rawTag);
  const current = loadGistTagSnapshot(accountKey);
  if (!tag) return current;

  const lower = tag.toLowerCase();
  const exists = current.pinnedTags.some((item) => item.toLowerCase() === lower);
  const pinnedTags = exists
    ? current.pinnedTags.filter((item) => item.toLowerCase() !== lower)
    : deduplicateTags([...current.pinnedTags, tag]);
  const next: GistTagStorageSnapshot = { ...current, pinnedTags };
  saveGistTagSnapshot(accountKey, next);
  return next;
};

export const migrateCustomTagsForGist = (
  accountKey: string | null | undefined,
  fromGistId: string,
  toGistId: string,
): GistTagStorageSnapshot => {
  const current = loadGistTagSnapshot(accountKey);
  const sourceTags = current.customTagsMap[fromGistId];
  if (!sourceTags || sourceTags.length === 0 || fromGistId === toGistId) {
    return current;
  }
  const nextMap = { ...current.customTagsMap };
  const targetExisting = nextMap[toGistId] ?? [];
  nextMap[toGistId] = deduplicateTags([...targetExisting, ...sourceTags]);
  delete nextMap[fromGistId];
  const next: GistTagStorageSnapshot = { ...current, customTagsMap: nextMap };
  saveGistTagSnapshot(accountKey, next);
  return next;
};

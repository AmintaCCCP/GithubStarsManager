import type { Gist, GistCategoryId, GistFolder, GistSearchFilters } from '../types';
import type { GistLanguageSummary, GistTagSummary } from '../types/gistExtensions';
import {
  formatFolderPath,
  getDescendantFolderIds,
  UNCATEGORIZED_FOLDER_ID,
} from './gistFolderUtils';

export const isLocalGist = (gist: Pick<Gist, 'storageScope'> | null | undefined): boolean =>
  gist?.storageScope === 'local';

export interface GistExtraFilters {
  tag?: string;
  language?: string;
  customTagsMap?: Record<string, string[]>;
  folderId?: string | null;
  folders?: readonly GistFolder[];
  snippetFolderMap?: Record<string, string>;
}

/**
 * Extracts Lepton-style `#tag` tokens from a Gist description while ignoring
 * fenced code blocks, inline code spans, and URL fragments (e.g. https://...#anchor).
 */
export const extractDescriptionTags = (description: string | null | undefined): string[] => {
  if (!description || !description.includes('#')) return [];
  // Strip fenced code blocks, inline code spans, and URLs before scanning for #tags
  const sanitized = description
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/https?:\/\/\S+/gi, ' ');

  const tagRegex =
    /(?:^|[\s,;|([{\u3000])#([A-Za-z0-9_\u4e00-\u9fff][A-Za-z0-9_\-.\u4e00-\u9fff]{0,47})/g;
  const seen = new Set<string>();
  const tags: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(sanitized)) !== null) {
    const rawTag = match[1].replace(/[.,;:!?)]+$/, '');
    if (!rawTag) continue;
    const lower = rawTag.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    tags.push(rawTag);
  }
  return tags;
};

export const getGistCombinedTags = (
  gist: Gist,
  customTagsMap?: Record<string, string[]>,
): { descriptionTags: string[]; customTags: string[]; allTags: string[] } => {
  const descriptionTags = extractDescriptionTags(gist.description);
  const customTags = customTagsMap?.[gist.id] ?? [];
  const seen = new Set<string>();
  const allTags: string[] = [];
  for (const tag of [...descriptionTags, ...customTags]) {
    const trimmed = tag.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    allTags.push(trimmed);
  }
  return { descriptionTags, customTags, allTags };
};

export const aggregateGistTags = (
  gists: Gist[],
  customTagsMap?: Record<string, string[]>,
  pinnedTags: string[] = [],
): GistTagSummary[] => {
  const pinnedSet = new Set(pinnedTags.map((tag) => tag.toLowerCase()));
  const counts = new Map<string, { label: string; count: number }>();

  for (const gist of gists) {
    const { allTags } = getGistCombinedTags(gist, customTagsMap);
    for (const tag of allTags) {
      const key = tag.toLowerCase();
      const existing = counts.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        counts.set(key, { label: tag, count: 1 });
      }
    }
  }

  return Array.from(counts.entries())
    .map(([key, entry]) => ({
      tag: entry.label,
      count: entry.count,
      pinned: pinnedSet.has(key),
    }))
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (b.count !== a.count) return b.count - a.count;
      return a.tag.localeCompare(b.tag);
    });
};

export const aggregateGistLanguages = (gists: Gist[]): GistLanguageSummary[] => {
  const counts = new Map<string, number>();
  for (const gist of gists) {
    const languagesInGist = new Set<string>();
    for (const file of Object.values(gist.files || {})) {
      if (file.language?.trim()) {
        languagesInGist.add(file.language.trim());
      }
    }
    for (const lang of languagesInGist) {
      counts.set(lang, (counts.get(lang) ?? 0) + 1);
    }
  }

  return Array.from(counts.entries())
    .map(([language, count]) => ({ language, count }))
    .sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      return a.language.localeCompare(b.language);
    });
};

const extensionLanguageMap: Record<string, string> = {
  js: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  py: 'python',
  rb: 'ruby',
  go: 'go',
  rs: 'rust',
  java: 'java',
  kt: 'kotlin',
  swift: 'swift',
  php: 'php',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  cs: 'csharp',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  ps1: 'powershell',
  html: 'xml',
  xml: 'xml',
  css: 'css',
  scss: 'scss',
  json: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  md: 'markdown',
  markdown: 'markdown',
  sql: 'sql',
  dockerfile: 'dockerfile',
};

export const getGistTitle = (gist: Gist): string => {
  if (gist.description?.trim()) return gist.description.trim();
  const firstFile = Object.keys(gist.files || {})[0];
  return firstFile || `gist:${gist.id.slice(0, 8)}`;
};

export const getGistFileCount = (gist: Gist): number => Object.keys(gist.files || {}).length;

export const getGistPrimaryLanguage = (gist: Gist): string | null => {
  const file = Object.values(gist.files || {}).find((item) => item.language);
  return file?.language || null;
};

export const inferGistCodeLanguage = (filename: string, apiLanguage?: string | null): string => {
  if (apiLanguage) {
    const normalized = apiLanguage.toLowerCase().replace(/\s+/g, '-');
    return normalized === 'text' ? 'plaintext' : normalized;
  }
  const lower = filename.toLowerCase();
  if (lower === 'dockerfile') return 'dockerfile';
  if (!lower.includes('.')) return extensionLanguageMap[lower] || 'plaintext';
  const extension = lower.split('.').pop() || '';
  return extensionLanguageMap[extension] || extension || 'plaintext';
};

export const getGistCategoryItems = (
  category: GistCategoryId,
  gists: Gist[],
  starredGists: Gist[],
  currentUserLogin?: string,
  localSnippets: Gist[] = [],
): Gist[] => {
  const starredIds = new Set(starredGists.map((gist) => gist.id));
  const byId = new Map<string, Gist>();

  [...localSnippets, ...gists, ...starredGists].forEach((gist) => {
    const existing = byId.get(gist.id);
    byId.set(gist.id, {
      ...(existing || gist),
      ...gist,
      starred: gist.starred || starredIds.has(gist.id) || existing?.starred,
      // 显式保留可选元数据，避免展开时 undefined 覆盖已有值
      ai_summary: gist.ai_summary ?? existing?.ai_summary,
      analyzed_at: gist.analyzed_at ?? existing?.analyzed_at,
      analysis_failed: gist.analysis_failed ?? existing?.analysis_failed,
      analysis_error: gist.analysis_error ?? existing?.analysis_error,
      storageScope: gist.storageScope ?? existing?.storageScope,
      folderId: gist.folderId !== undefined ? gist.folderId : existing?.folderId,
      localUpdatedAt: gist.localUpdatedAt ?? existing?.localUpdatedAt,
    });
  });

  const all = Array.from(byId.values());
  if (category === 'local') return all.filter((gist) => isLocalGist(gist));
  if (category === 'starred') {
    return all.filter((gist) => !isLocalGist(gist) && (starredIds.has(gist.id) || gist.starred));
  }
  if (category === 'mine') {
    return all.filter((gist) => !isLocalGist(gist) && gist.owner?.login === currentUserLogin);
  }
  return all;
};

export const applyGistAnalysisFilter = (
  gists: Gist[],
  isAnalyzed: GistSearchFilters['isAnalyzed'],
): Gist[] => {
  if (isAnalyzed === undefined) return gists;
  return gists.filter((gist) => {
    const analyzed = !!gist.analyzed_at && !gist.analysis_failed;
    return isAnalyzed ? analyzed : !analyzed;
  });
};

export const applyGistTagAndLanguageFilter = (
  gists: Gist[],
  extraFilters?: GistExtraFilters,
): Gist[] => {
  if (!extraFilters) return gists;
  let filtered = gists;

  const targetTag = extraFilters.tag?.trim().toLowerCase();
  if (targetTag) {
    filtered = filtered.filter((gist) => {
      const { allTags } = getGistCombinedTags(gist, extraFilters.customTagsMap);
      return allTags.some((tag) => tag.toLowerCase() === targetTag);
    });
  }

  const targetLanguage = extraFilters.language?.trim().toLowerCase();
  if (targetLanguage) {
    filtered = filtered.filter((gist) =>
      Object.values(gist.files || {}).some(
        (file) => (file.language || '').trim().toLowerCase() === targetLanguage,
      ),
    );
  }

  const targetFolderId = extraFilters.folderId;
  if (targetFolderId) {
    const folders = extraFilters.folders ?? [];
    const snippetFolderMap = extraFilters.snippetFolderMap ?? {};
    const validFolderIds = new Set(folders.map((folder) => folder.id));
    if (targetFolderId === UNCATEGORIZED_FOLDER_ID) {
      filtered = filtered.filter((gist) => {
        const assigned = snippetFolderMap[gist.id] ?? gist.folderId ?? null;
        return !assigned || !validFolderIds.has(assigned);
      });
    } else {
      const matchingIds = getDescendantFolderIds(targetFolderId, folders);
      filtered = filtered.filter((gist) => {
        const assigned = snippetFolderMap[gist.id] ?? gist.folderId ?? null;
        return Boolean(assigned && matchingIds.has(assigned));
      });
    }
  }

  return filtered;
};

export const filterAndSortGists = (
  gists: Gist[],
  filters: GistSearchFilters,
  extraFilters?: GistExtraFilters,
): Gist[] => {
  const queryWords = filters.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  let filtered = gists;

  if (queryWords.length > 0) {
    const folders = extraFilters?.folders ?? [];
    const snippetFolderMap = extraFilters?.snippetFolderMap ?? {};
    filtered = filtered.filter((gist) => {
      // 逐字段匹配并提前中断，避免把所有文件内容拼接成超大字符串导致的性能问题。
      const { allTags } = getGistCombinedTags(gist, extraFilters?.customTagsMap);
      const assignedFolderId = snippetFolderMap[gist.id] ?? gist.folderId ?? null;
      const folderPath = assignedFolderId ? formatFolderPath(assignedFolderId, folders) : '';
      const fields = [
        gist.description || '',
        gist.owner?.login || '',
        gist.ai_summary || '',
        folderPath,
        ...allTags,
      ];
      const files = Object.values(gist.files || {});
      return queryWords.every((word) => {
        if (fields.some((field) => field.toLowerCase().includes(word))) return true;
        return files.some(
          (file) =>
            file.filename.toLowerCase().includes(word) ||
            (file.language || '').toLowerCase().includes(word) ||
            (file.type || '').toLowerCase().includes(word) ||
            (file.content || '').toLowerCase().includes(word),
        );
      });
    });
  }

  filtered = applyGistAnalysisFilter(filtered, filters.isAnalyzed);
  filtered = applyGistTagAndLanguageFilter(filtered, extraFilters);

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    const getSortValue = (gist: Gist): number | string => {
      switch (filters.sortBy) {
        case 'created':
          return new Date(gist.created_at).getTime();
        case 'name':
          return getGistTitle(gist).toLowerCase();
        case 'files':
          return getGistFileCount(gist);
        case 'updated':
        default:
          return new Date(gist.updated_at).getTime();
      }
    };

    const aValue = getSortValue(a);
    const bValue = getSortValue(b);
    if (aValue < bValue) return filters.sortOrder === 'desc' ? 1 : -1;
    if (aValue > bValue) return filters.sortOrder === 'desc' ? -1 : 1;
    return 0;
  });

  return sorted;
};

export const resolveGistAiSearchResults = (
  aiResults: Gist[],
  currentItems: Gist[],
  filters: GistSearchFilters,
  preserveAiOrder: boolean,
  extraFilters?: GistExtraFilters,
): Gist[] => {
  const currentById = new Map(currentItems.map((gist) => [gist.id, gist]));
  const latestAiItems = aiResults.flatMap((gist) => {
    const current = currentById.get(gist.id);
    return current ? [current] : [];
  });
  const orderedItems = preserveAiOrder
    ? latestAiItems
    : filterAndSortGists(latestAiItems, { ...filters, query: '' }, extraFilters);
  return applyGistTagAndLanguageFilter(
    applyGistAnalysisFilter(orderedItems, filters.isAnalyzed),
    extraFilters,
  );
};

export type GistEmptyStateKind = 'filtered' | 'empty-folder' | 'local-or-offline' | 'cloud-empty';

export interface ResolveGistEmptyStateInput {
  selectedCategory: GistCategoryId;
  hasGitHubToken: boolean;
  selectedFolderId: string | null;
  hasNonFolderFilters: boolean;
  categoryItemCount: number;
}

/**
 * Resolves the mutually exclusive empty-state variant for the Gist list so
 * local/offline views and empty named folders never fall back to a broken
 * cloud-sync CTA or a filter-mismatch dead end.
 */
export const resolveGistEmptyState = ({
  selectedCategory,
  hasGitHubToken,
  selectedFolderId,
  hasNonFolderFilters,
  categoryItemCount,
}: ResolveGistEmptyStateInput): GistEmptyStateKind => {
  if (hasNonFolderFilters) {
    return 'filtered';
  }
  const isNamedFolder = selectedFolderId !== null && selectedFolderId !== UNCATEGORIZED_FOLDER_ID;
  if (isNamedFolder) {
    return 'empty-folder';
  }
  if (categoryItemCount > 0 || selectedFolderId === UNCATEGORIZED_FOLDER_ID) {
    return 'filtered';
  }
  if (selectedCategory === 'local' || !hasGitHubToken) {
    return 'local-or-offline';
  }
  return 'cloud-empty';
};

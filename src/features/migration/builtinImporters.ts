import type {
  MigrationImportItem,
  MigrationImportProvider,
  MigrationImportResult,
} from '../../plugins/migrationProviders';

const RESERVED_GITHUB_OWNERS = new Set([
  'about',
  'account',
  'apps',
  'blog',
  'collections',
  'contact',
  'customer-stories',
  'enterprise',
  'events',
  'explore',
  'features',
  'gist',
  'gists',
  'issues',
  'join',
  'login',
  'logout',
  'marketplace',
  'new',
  'notifications',
  'orgs',
  'organizations',
  'pricing',
  'pulls',
  'search',
  'security',
  'sessions',
  'settings',
  'signup',
  'site',
  'sponsors',
  'stars',
  'team',
  'topics',
  'trending',
  'users',
  'watching',
]);

const OWNER_REPO_SEGMENT_RE = /^[A-Za-z0-9_.-]+$/;

/**
 * Extracts a normalized `owner/repo` string from a GitHub URL or `owner/repo` slug.
 */
export function extractGitHubFullName(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Direct owner/repo format (exactly two segments without URL scheme or github.com host)
  if (!trimmed.includes('://')) {
    const clean = trimmed.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
    const parts = clean.split('/');
    if (
      parts.length === 2 &&
      parts[0].toLowerCase() !== 'github.com' &&
      parts[0].toLowerCase() !== 'www.github.com' &&
      OWNER_REPO_SEGMENT_RE.test(parts[0]) &&
      OWNER_REPO_SEGMENT_RE.test(parts[1]) &&
      !RESERVED_GITHUB_OWNERS.has(parts[0].toLowerCase())
    ) {
      return `${parts[0]}/${parts[1]}`;
    }
  }

  try {
    const urlStr =
      trimmed.startsWith('http://') || trimmed.startsWith('https://')
        ? trimmed
        : `https://${trimmed}`;
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase();
    if (host !== 'github.com' && host !== 'www.github.com') return null;

    const segments = parsed.pathname
      .split('/')
      .map((s) => s.trim())
      .filter(Boolean);
    if (segments.length < 2) return null;

    const owner = segments[0];
    const repo = segments[1].replace(/\.git$/i, '');
    if (
      !OWNER_REPO_SEGMENT_RE.test(owner) ||
      !OWNER_REPO_SEGMENT_RE.test(repo) ||
      RESERVED_GITHUB_OWNERS.has(owner.toLowerCase())
    ) {
      return null;
    }
    return `${owner}/${repo}`;
  } catch {
    return null;
  }
}

function normalizeTagList(raw: unknown): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    const out: string[] = [];
    for (const item of raw) {
      if (typeof item === 'string') {
        const t = item.trim();
        if (t) out.push(t);
      } else if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        const name =
          typeof obj.name === 'string' ? obj.name : typeof obj.title === 'string' ? obj.title : '';
        if (name.trim()) out.push(name.trim());
      }
    }
    return out;
  }
  if (typeof raw === 'string') {
    return raw
      .split(/[,;|]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function dedupeAndMergeItems(items: MigrationImportItem[]): MigrationImportItem[] {
  const byKey = new Map<string, MigrationImportItem>();
  for (const item of items) {
    const key = item.fullName.toLowerCase();
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, {
        ...item,
        tags: Array.from(new Set(item.tags.map((t) => t.trim()).filter(Boolean))),
      });
      continue;
    }
    const mergedTags = Array.from(
      new Set([...existing.tags, ...item.tags.map((t) => t.trim()).filter(Boolean)]),
    );
    existing.tags = mergedTags;
    if (!existing.category && item.category) existing.category = item.category;
    if (!existing.description && item.description) existing.description = item.description;
    if (item.note && item.note !== existing.note) {
      existing.note = existing.note ? `${existing.note}\n${item.note}` : item.note;
    }
    if (!existing.language && item.language) existing.language = item.language;
    if (existing.stargazersCount === undefined && item.stargazersCount !== undefined) {
      existing.stargazersCount = item.stargazersCount;
    }
    if (!existing.starredAt && item.starredAt) existing.starredAt = item.starredAt;
  }
  return Array.from(byKey.values());
}

/**
 * Parses RFC 4180 CSV text into rows of string cells (supports UTF-8 BOM, quoted fields,
 * escaped double quotes, and CRLF/LF newlines).
 */
export function parseCsvRows(input: string): string[][] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(cell);
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

// 1. Browser Bookmarks HTML (Netscape Bookmark format)
function stripHtmlTags(input: string): string {
  let result = '';
  let inTag = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === '<') {
      inTag = true;
    } else if (ch === '>') {
      inTag = false;
    } else if (!inTag) {
      result += ch;
    }
  }
  return result.trim();
}

export const browserBookmarksHtmlImporter: MigrationImportProvider = {
  id: 'browser-bookmarks-html',
  name: 'Browser Bookmarks (HTML)',
  extensions: ['.html', '.htm'],
  detect(content, fileName) {
    const lowerName = fileName.toLowerCase();
    const hasNetscapeHeader = /<!DOCTYPE\s+NETSCAPE-Bookmark-file-1>/i.test(content);
    const hasBookmarkTags = /<DL>/i.test(content) && /<A\s+[^>]*HREF=/i.test(content);
    if (hasNetscapeHeader) return 95;
    if (hasBookmarkTags && (lowerName.endsWith('.html') || lowerName.endsWith('.htm'))) return 85;
    if (hasBookmarkTags) return 70;
    return 0;
  },
  parse(content): MigrationImportResult {
    const items: MigrationImportItem[] = [];
    const warnings: string[] = [];
    let ignoredCount = 0;

    // Lightweight stack-based folder tracker over Netscape Bookmark HTML tokens
    const folderStack: string[] = [];
    let pendingFolderName: string | null = null;
    let lastItem: MigrationImportItem | null = null;

    const tokenRe =
      /<H3[^>]*>([\s\S]*?)<\/H3>|<DL[^>]*>|<\/DL>|<A\s+([^>]*?)>([\s\S]*?)<\/A>|<DD>([^\n<]*)/gi;

    let match: RegExpExecArray | null;
    while ((match = tokenRe.exec(content)) !== null) {
      const fullMatch = match[0];
      if (match[1] !== undefined) {
        pendingFolderName = stripHtmlTags(match[1]);
        lastItem = null;
      } else if (/^<DL/i.test(fullMatch)) {
        if (pendingFolderName !== null) {
          folderStack.push(pendingFolderName);
          pendingFolderName = null;
        }
        lastItem = null;
      } else if (/^<\/DL/i.test(fullMatch)) {
        if (folderStack.length > 0) folderStack.pop();
        lastItem = null;
      } else if (match[2] !== undefined) {
        const attrs = match[2];
        const title = stripHtmlTags(match[3] ?? '');
        const hrefMatch = /HREF\s*=\s*["']([^"']+)["']/i.exec(attrs);
        const href = hrefMatch?.[1] ?? '';
        const fullName = extractGitHubFullName(href);
        if (!fullName) {
          ignoredCount += 1;
          lastItem = null;
          continue;
        }
        const meaningfulFolders = folderStack.filter(
          (f) =>
            f && !/^(bookmarks\s*bar|bookmarks\s*menu|书签栏|收藏夹栏|other bookmarks)$/i.test(f),
        );
        const category = meaningfulFolders[meaningfulFolders.length - 1];
        const tags = meaningfulFolders.slice(0, -1);
        const addDateMatch = /ADD_DATE\s*=\s*["']?(\d+)["']?/i.exec(attrs);
        let starredAt: string | undefined;
        if (addDateMatch) {
          const sec = Number(addDateMatch[1]);
          if (Number.isFinite(sec) && sec > 0) {
            starredAt = new Date(sec * 1000).toISOString();
          }
        }
        const item: MigrationImportItem = {
          fullName,
          url: `https://github.com/${fullName}`,
          tags,
          category,
          note: title && title.toLowerCase() !== fullName.toLowerCase() ? title : undefined,
          starredAt,
        };
        items.push(item);
        lastItem = item;
      } else if (match[4] !== undefined && lastItem) {
        const ddText = match[4].trim();
        if (ddText) {
          lastItem.note = lastItem.note ? `${lastItem.note}\n${ddText}` : ddText;
        }
      }
    }

    return {
      sourceId: this.id,
      sourceName: this.name,
      items: dedupeAndMergeItems(items),
      warnings,
      ignoredCount,
    };
  },
};

function safeParseJson(content: string): unknown {
  try {
    return JSON.parse(content);
  } catch {
    return null;
  }
}

// 2. Astral JSON
export const astralJsonImporter: MigrationImportProvider = {
  id: 'astral-json',
  name: 'Astral (JSON)',
  extensions: ['.json'],
  detect(content, fileName) {
    const parsed = safeParseJson(content);
    if (!parsed || typeof parsed !== 'object') return 0;
    const lowerName = fileName.toLowerCase();
    if (!Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      if (Array.isArray(obj.stars) && (Array.isArray(obj.tags) || lowerName.includes('astral'))) {
        return 92;
      }
    }
    return 0;
  },
  parse(content): MigrationImportResult {
    const parsed = safeParseJson(content) as Record<string, unknown> | null;
    const items: MigrationImportItem[] = [];
    const warnings: string[] = [];
    let ignoredCount = 0;

    const tagIdMap = new Map<string | number, string>();
    if (parsed && Array.isArray(parsed.tags)) {
      for (const tag of parsed.tags) {
        if (tag && typeof tag === 'object') {
          const rec = tag as Record<string, unknown>;
          if (
            (typeof rec.id === 'string' || typeof rec.id === 'number') &&
            typeof rec.name === 'string'
          ) {
            tagIdMap.set(rec.id, rec.name.trim());
          }
        }
      }
    }

    const stars = parsed && Array.isArray(parsed.stars) ? parsed.stars : [];
    for (const entry of stars) {
      if (!entry || typeof entry !== 'object') {
        ignoredCount += 1;
        continue;
      }
      const rec = entry as Record<string, unknown>;
      const rawRef =
        (typeof rec.full_name === 'string' && rec.full_name) ||
        (typeof rec.fullName === 'string' && rec.fullName) ||
        (typeof rec.repoName === 'string' && rec.repoName) ||
        (typeof rec.html_url === 'string' && rec.html_url) ||
        (typeof rec.url === 'string' && rec.url) ||
        '';
      const fullName = extractGitHubFullName(rawRef);
      if (!fullName) {
        ignoredCount += 1;
        continue;
      }
      const resolvedTags: string[] = [];
      if (Array.isArray(rec.tags)) {
        for (const t of rec.tags) {
          if (typeof t === 'number' || typeof t === 'string') {
            const mapped = tagIdMap.get(t);
            resolvedTags.push(mapped ?? String(t));
          } else if (
            t &&
            typeof t === 'object' &&
            typeof (t as Record<string, unknown>).name === 'string'
          ) {
            resolvedTags.push(String((t as Record<string, unknown>).name));
          }
        }
      }
      const note =
        typeof rec.notes === 'string'
          ? rec.notes.trim()
          : typeof rec.note === 'string'
            ? rec.note.trim()
            : undefined;
      items.push({
        fullName,
        url: `https://github.com/${fullName}`,
        description: typeof rec.description === 'string' ? rec.description : undefined,
        tags: resolvedTags,
        category: resolvedTags[0],
        note: note || undefined,
        language: typeof rec.language === 'string' ? rec.language : undefined,
        stargazersCount:
          typeof rec.stargazers_count === 'number' ? rec.stargazers_count : undefined,
      });
    }

    return {
      sourceId: this.id,
      sourceName: this.name,
      items: dedupeAndMergeItems(items),
      warnings,
      ignoredCount,
    };
  },
};

// 3. OhMyStar / Starcat JSON
export const ohMyStarJsonImporter: MigrationImportProvider = {
  id: 'ohmystar-starcat-json',
  name: 'OhMyStar / Starcat (JSON)',
  extensions: ['.json'],
  detect(content, fileName) {
    const parsed = safeParseJson(content);
    if (!parsed || typeof parsed !== 'object') return 0;
    const lowerName = fileName.toLowerCase();
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as Record<string, unknown>).repos)
        ? ((parsed as Record<string, unknown>).repos as unknown[])
        : Array.isArray((parsed as Record<string, unknown>).repositories)
          ? ((parsed as Record<string, unknown>).repositories as unknown[])
          : null;
    if (!list || list.length === 0) return 0;
    const sample = list[0];
    if (!sample || typeof sample !== 'object') return 0;
    const rec = sample as Record<string, unknown>;
    const hasOhMyStarFields =
      'repo_name' in rec || 'memo' in rec || 'remark' in rec || 'categories' in rec;
    if (hasOhMyStarFields) return 88;
    if (lowerName.includes('ohmystar') || lowerName.includes('starcat')) return 86;
    return 0;
  },
  parse(content): MigrationImportResult {
    const parsed = safeParseJson(content);
    const list: unknown[] = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object'
        ? (((parsed as Record<string, unknown>).repos as unknown[]) ??
          ((parsed as Record<string, unknown>).repositories as unknown[]) ??
          [])
        : [];
    const items: MigrationImportItem[] = [];
    let ignoredCount = 0;

    for (const entry of list) {
      if (!entry || typeof entry !== 'object') {
        ignoredCount += 1;
        continue;
      }
      const rec = entry as Record<string, unknown>;
      const rawRef =
        (typeof rec.full_name === 'string' && rec.full_name) ||
        (typeof rec.repo_name === 'string' && rec.repo_name) ||
        (typeof rec.html_url === 'string' && rec.html_url) ||
        (typeof rec.url === 'string' && rec.url) ||
        '';
      const fullName = extractGitHubFullName(rawRef);
      if (!fullName) {
        ignoredCount += 1;
        continue;
      }
      const tags = [...normalizeTagList(rec.tags), ...normalizeTagList(rec.topics)];
      const categories = normalizeTagList(rec.categories);
      const category =
        typeof rec.category === 'string' && rec.category.trim()
          ? rec.category.trim()
          : categories[0];
      const note =
        (typeof rec.memo === 'string' && rec.memo.trim()) ||
        (typeof rec.remark === 'string' && rec.remark.trim()) ||
        (typeof rec.note === 'string' && rec.note.trim()) ||
        undefined;

      items.push({
        fullName,
        url: `https://github.com/${fullName}`,
        description: typeof rec.description === 'string' ? rec.description : undefined,
        tags,
        category,
        note,
        language: typeof rec.language === 'string' ? rec.language : undefined,
        stargazersCount:
          typeof rec.stargazers_count === 'number'
            ? rec.stargazers_count
            : typeof rec.stars === 'number'
              ? rec.stars
              : undefined,
      });
    }

    return {
      sourceId: this.id,
      sourceName: this.name,
      items: dedupeAndMergeItems(items),
      warnings: [],
      ignoredCount,
    };
  },
};

// 4. Starfolio / GitHub API Stars JSON
export const starfolioGithubJsonImporter: MigrationImportProvider = {
  id: 'starfolio-github-json',
  name: 'GitHub Stars / Starfolio (JSON)',
  extensions: ['.json'],
  detect(content) {
    const parsed = safeParseJson(content);
    if (!parsed) return 0;
    // Do not hijack native GithubStarsManager backup JSON ({ version, exportDate, data })
    if (!Array.isArray(parsed) && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      if ('exportDate' in obj && 'data' in obj && typeof obj.data === 'object') {
        return 0;
      }
      if (Array.isArray(obj.items) && obj.items.length > 0) {
        const first = obj.items[0] as Record<string, unknown>;
        if (first && typeof first === 'object' && ('full_name' in first || 'html_url' in first)) {
          return 75;
        }
      }
      return 0;
    }
    if (Array.isArray(parsed) && parsed.length > 0) {
      const first = parsed[0] as Record<string, unknown>;
      if (!first || typeof first !== 'object') return 0;
      if (
        'full_name' in first ||
        'html_url' in first ||
        ('repo' in first && typeof first.repo === 'object')
      ) {
        return 78;
      }
    }
    return 0;
  },
  parse(content): MigrationImportResult {
    const parsed = safeParseJson(content);
    const list: unknown[] = Array.isArray(parsed)
      ? parsed
      : parsed &&
          typeof parsed === 'object' &&
          Array.isArray((parsed as Record<string, unknown>).items)
        ? ((parsed as Record<string, unknown>).items as unknown[])
        : [];
    const items: MigrationImportItem[] = [];
    let ignoredCount = 0;

    for (const entry of list) {
      if (!entry || typeof entry !== 'object') {
        ignoredCount += 1;
        continue;
      }
      const wrapper = entry as Record<string, unknown>;
      const repoObj =
        wrapper.repo && typeof wrapper.repo === 'object'
          ? (wrapper.repo as Record<string, unknown>)
          : wrapper;
      const rawRef =
        (typeof repoObj.full_name === 'string' && repoObj.full_name) ||
        (typeof repoObj.html_url === 'string' && repoObj.html_url) ||
        (typeof repoObj.url === 'string' && repoObj.url) ||
        '';
      const fullName = extractGitHubFullName(rawRef);
      if (!fullName) {
        ignoredCount += 1;
        continue;
      }
      const tags = [
        ...normalizeTagList(repoObj.topics),
        ...normalizeTagList(repoObj.tags),
        ...normalizeTagList(wrapper.tags),
      ];
      items.push({
        fullName,
        url: `https://github.com/${fullName}`,
        description: typeof repoObj.description === 'string' ? repoObj.description : undefined,
        tags,
        category:
          typeof wrapper.category === 'string' && wrapper.category.trim()
            ? wrapper.category.trim()
            : typeof repoObj.category === 'string' && repoObj.category.trim()
              ? repoObj.category.trim()
              : undefined,
        note:
          typeof wrapper.note === 'string' && wrapper.note.trim()
            ? wrapper.note.trim()
            : typeof repoObj.note === 'string' && repoObj.note.trim()
              ? repoObj.note.trim()
              : undefined,
        starredAt:
          typeof wrapper.starred_at === 'string'
            ? wrapper.starred_at
            : typeof repoObj.starred_at === 'string'
              ? repoObj.starred_at
              : undefined,
        language: typeof repoObj.language === 'string' ? repoObj.language : undefined,
        stargazersCount:
          typeof repoObj.stargazers_count === 'number' ? repoObj.stargazers_count : undefined,
      });
    }

    return {
      sourceId: this.id,
      sourceName: this.name,
      items: dedupeAndMergeItems(items),
      warnings: [],
      ignoredCount,
    };
  },
};

// 5. Awesome / Markdown List
export const awesomeMarkdownImporter: MigrationImportProvider = {
  id: 'awesome-markdown',
  name: 'Awesome / Markdown List',
  extensions: ['.md', '.markdown', '.txt'],
  detect(content, fileName) {
    const lowerName = fileName.toLowerCase();
    const hasGithubLink =
      /https?:\/\/(?:www\.)?github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/i.test(content);
    if (!hasGithubLink) return 0;
    if (lowerName.endsWith('.md') || lowerName.endsWith('.markdown')) return 90;
    if (/^\s*#{1,6}\s+/m.test(content) && /\[[^\]]+\]\(https?:\/\/github\.com\//i.test(content)) {
      return 80;
    }
    if (lowerName.endsWith('.txt')) return 60;
    return 0;
  },
  parse(content): MigrationImportResult {
    const items: MigrationImportItem[] = [];
    let ignoredCount = 0;
    let currentCategory: string | undefined;

    const lines = content.split(/\r?\n/);
    const mdLinkRe = /\[([^\]]+)\]\((https?:\/\/(?:www\.)?github\.com\/[^)\s]+)\)/gi;
    const bareUrlRe = /(https?:\/\/(?:www\.)?github\.com\/[^\s)<>]+)/gi;

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;

      const headingMatch = /^#{1,6}\s+(.+)$/.exec(line);
      if (headingMatch) {
        const heading = headingMatch[1].replace(/[#*`]/g, '').trim();
        if (heading && !/^(contents|table of contents|license|contributing)$/i.test(heading)) {
          currentCategory = heading;
        }
        continue;
      }

      let foundInLine = false;
      mdLinkRe.lastIndex = 0;
      let linkMatch: RegExpExecArray | null;
      while ((linkMatch = mdLinkRe.exec(line)) !== null) {
        const fullName = extractGitHubFullName(linkMatch[2]);
        if (!fullName) {
          ignoredCount += 1;
          continue;
        }
        foundInLine = true;
        const afterLink = line
          .slice(linkMatch.index + linkMatch[0].length)
          .replace(/^[\s\-–—:|]+/, '')
          .trim();
        items.push({
          fullName,
          url: `https://github.com/${fullName}`,
          tags: [],
          category: currentCategory,
          note: afterLink || undefined,
        });
      }

      if (!foundInLine) {
        bareUrlRe.lastIndex = 0;
        let urlMatch: RegExpExecArray | null;
        while ((urlMatch = bareUrlRe.exec(line)) !== null) {
          const fullName = extractGitHubFullName(urlMatch[1]);
          if (!fullName) {
            ignoredCount += 1;
            continue;
          }
          items.push({
            fullName,
            url: `https://github.com/${fullName}`,
            tags: [],
            category: currentCategory,
          });
        }
      }
    }

    return {
      sourceId: this.id,
      sourceName: this.name,
      items: dedupeAndMergeItems(items),
      warnings: [],
      ignoredCount,
    };
  },
};

// 6. CSV Importer
export const csvImporter: MigrationImportProvider = {
  id: 'csv-import',
  name: 'CSV Spreadsheet',
  extensions: ['.csv'],
  detect(content, fileName) {
    const lowerName = fileName.toLowerCase();
    const rows = parseCsvRows(content.slice(0, 4096));
    if (rows.length < 2) return 0;
    const header = rows[0].map((c) => c.trim().toLowerCase());
    const hasRepoCol = header.some((col) =>
      ['full_name', 'fullname', 'repo', 'repository', 'html_url', 'url', 'link'].includes(col),
    );
    if (hasRepoCol && lowerName.endsWith('.csv')) return 95;
    if (hasRepoCol) return 82;
    if (lowerName.endsWith('.csv')) return 65;
    return 0;
  },
  parse(content): MigrationImportResult {
    const rows = parseCsvRows(content);
    if (rows.length < 2) {
      return {
        sourceId: this.id,
        sourceName: this.name,
        items: [],
        warnings: [],
        ignoredCount: 0,
      };
    }

    const header = rows[0].map((c) => c.trim().toLowerCase());
    const findCol = (candidates: string[]) => header.findIndex((h) => candidates.includes(h));

    const nameCol = findCol(['full_name', 'fullname', 'repo', 'repository', 'repo_name']);
    const urlCol = findCol(['html_url', 'url', 'link', 'github_url']);
    const descCol = findCol(['description', 'desc']);
    const tagsCol = findCol(['ai_tags', 'tags', 'topics']);
    const catCol = findCol(['custom_category', 'category', 'ai_category', 'folder']);
    const noteCol = findCol(['custom_description', 'note', 'notes', 'memo', 'remark']);
    const langCol = findCol(['language', 'lang']);
    const starsCol = findCol(['stargazers_count', 'stars', 'star_count']);
    const starredAtCol = findCol(['starred_at', 'starredat']);

    const items: MigrationImportItem[] = [];
    let ignoredCount = 0;

    for (let i = 1; i < rows.length; i += 1) {
      const row = rows[i];
      const rawRef =
        (nameCol >= 0 ? row[nameCol] : '') || (urlCol >= 0 ? row[urlCol] : '') || row[0] || '';
      const fullName = extractGitHubFullName(rawRef);
      if (!fullName) {
        ignoredCount += 1;
        continue;
      }

      const rawStarsCell = starsCol >= 0 ? row[starsCol]?.trim() : '';
      const rawStars = rawStarsCell ? Number(rawStarsCell) : NaN;
      items.push({
        fullName,
        url: `https://github.com/${fullName}`,
        description: descCol >= 0 && row[descCol]?.trim() ? row[descCol].trim() : undefined,
        tags: tagsCol >= 0 ? normalizeTagList(row[tagsCol]) : [],
        category: catCol >= 0 && row[catCol]?.trim() ? row[catCol].trim() : undefined,
        note: noteCol >= 0 && row[noteCol]?.trim() ? row[noteCol].trim() : undefined,
        language: langCol >= 0 && row[langCol]?.trim() ? row[langCol].trim() : undefined,
        stargazersCount: Number.isFinite(rawStars) ? rawStars : undefined,
        starredAt:
          starredAtCol >= 0 && row[starredAtCol]?.trim() ? row[starredAtCol].trim() : undefined,
      });
    }

    return {
      sourceId: this.id,
      sourceName: this.name,
      items: dedupeAndMergeItems(items),
      warnings: [],
      ignoredCount,
    };
  },
};

export const BUILTIN_IMPORT_PROVIDERS: readonly MigrationImportProvider[] = [
  browserBookmarksHtmlImporter,
  astralJsonImporter,
  ohMyStarJsonImporter,
  starfolioGithubJsonImporter,
  awesomeMarkdownImporter,
  csvImporter,
];

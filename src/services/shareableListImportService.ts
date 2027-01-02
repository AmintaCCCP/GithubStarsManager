import { createGitHubApiService, createGitHubListsApiService } from './githubApiFactory';
import {
  classifyImportSourceUrl,
  extractGroupedRepositoryCandidates,
  type GroupedImportedRepositoryCandidate,
  type ImportSourceClassification,
} from '../utils/repositoryImport';
import { logger } from './logger';

export const SHAREABLE_LIST_MAX_CANDIDATES = 500;
const USER_STARS_PER_PAGE = 100;
const USER_STARS_MAX_PAGES = 5;

export interface ShareableListImportResult {
  sourceType: Exclude<ImportSourceClassification['type'], 'unknown'>;
  sourceTitle: string;
  candidates: GroupedImportedRepositoryCandidate[];
  duplicates: number;
  groups: string[];
}

export class ShareableListImportError extends Error {
  readonly code: 'unsupported-url' | 'list-not-found' | 'empty-list' | 'fetch-failed';

  constructor(
    code: 'unsupported-url' | 'list-not-found' | 'empty-list' | 'fetch-failed',
    message: string,
  ) {
    super(message);
    this.name = 'ShareableListImportError';
    this.code = code;
  }
}

/** 将星单名称归一化为 GitHub Star List URL slug 形态（小写、非字母数字折叠为连字符）。 */
function slugifyListName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(
      /[^a-z0-9\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu,
      '-',
    )
    .replace(/^-+|-+$/g, '');
}

function matchesListSlug(listName: string, targetSlug: string): boolean {
  const normalizedTarget = targetSlug.trim().toLowerCase();
  if (!normalizedTarget) return false;
  if (listName.trim().toLowerCase() === normalizedTarget) return true;
  return slugifyListName(listName) === slugifyListName(normalizedTarget);
}

function buildCandidatesFromFullNames(entries: Array<{ fullName: string; groupName?: string }>): {
  candidates: GroupedImportedRepositoryCandidate[];
  duplicates: number;
  groups: string[];
} {
  const seen = new Set<string>();
  const groupSet = new Set<string>();
  const candidates: GroupedImportedRepositoryCandidate[] = [];
  let duplicates = 0;

  for (const entry of entries) {
    const key = entry.fullName.toLowerCase();
    if (seen.has(key)) {
      duplicates += 1;
      continue;
    }
    if (candidates.length >= SHAREABLE_LIST_MAX_CANDIDATES) {
      break;
    }
    seen.add(key);
    if (entry.groupName) {
      groupSet.add(entry.groupName);
    }
    candidates.push({
      repositoryFullName: entry.fullName,
      source: 'text',
      originalValue: `https://github.com/${entry.fullName}`,
      status: 'pending',
      matchedBy: 'github-url',
      confidence: 'high',
      ...(entry.groupName ? { groupName: entry.groupName } : {}),
    });
  }

  return { candidates, duplicates, groups: Array.from(groupSet) };
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (error instanceof DOMException && error.name === 'AbortError') return true;
  if (error instanceof Error && error.name === 'AbortError') return true;
  return false;
}

/**
 * 拉取任意远程 Markdown 文本（纯本地客户端，不做任何 SSRF/IP/协议/重定向限制）。
 */
async function fetchRemoteMarkdownText(url: string, signal?: AbortSignal): Promise<string> {
  const response = await fetch(url, {
    method: 'GET',
    redirect: 'follow',
    signal,
  });
  if (!response.ok) {
    throw new ShareableListImportError(
      'fetch-failed',
      `Failed to fetch Markdown (${response.status} ${response.statusText})`,
    );
  }
  return await response.text();
}

/**
 * 在线识别并拉取公开 GitHub Star List、他人公开 Stars 或 Awesome Markdown 清单，
 * 返回按原分组组织的仓库候选列表（最多 500 个）。
 */
export async function fetchShareableListCandidates(
  rawUrl: string,
  token: string,
  signal?: AbortSignal,
): Promise<ShareableListImportResult> {
  const classified = classifyImportSourceUrl(rawUrl);
  if (classified.type === 'unknown') {
    throw new ShareableListImportError(
      'unsupported-url',
      'Unsupported URL. Provide a GitHub Star List, public Stars page, repository, or Markdown URL.',
    );
  }

  logger.info('shareableListImport', 'Resolving online list source', {
    sourceType: classified.type,
    url: classified.url,
  });

  if (classified.type === 'github-star-list' || classified.type === 'github-user-lists') {
    const listsApi = createGitHubListsApiService(token);
    const allLists = await listsApi.getUserLists(classified.username, signal);
    const targetLists =
      classified.type === 'github-star-list'
        ? allLists.filter((list) => matchesListSlug(list.name, classified.listSlug))
        : allLists;

    if (classified.type === 'github-star-list' && targetLists.length === 0) {
      throw new ShareableListImportError(
        'list-not-found',
        `Star list "${classified.listSlug}" was not found for @${classified.username}.`,
      );
    }

    const entries: Array<{ fullName: string; groupName?: string }> = [];
    for (const list of targetLists) {
      for (const fullName of list.items) {
        entries.push({ fullName, groupName: list.name });
      }
    }

    const built = buildCandidatesFromFullNames(entries);
    if (built.candidates.length === 0) {
      throw new ShareableListImportError(
        'empty-list',
        'No repositories were found in this GitHub Star List.',
      );
    }

    return {
      sourceType: classified.type,
      sourceTitle:
        classified.type === 'github-star-list'
          ? targetLists[0].name
          : `@${classified.username} Lists`,
      ...built,
    };
  }

  if (classified.type === 'github-user-stars') {
    const api = createGitHubApiService(token);
    const entries: Array<{ fullName: string; groupName?: string }> = [];
    const groupName = `@${classified.username} Stars`;

    for (let page = 1; page <= USER_STARS_MAX_PAGES; page += 1) {
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const { items } = await api.getUserStarredWithTimestamps(classified.username, {
        page,
        perPage: USER_STARS_PER_PAGE,
        signal,
      });
      for (const item of items) {
        if (item.repo?.full_name) {
          entries.push({ fullName: item.repo.full_name, groupName });
        }
      }
      if (items.length < USER_STARS_PER_PAGE || entries.length >= SHAREABLE_LIST_MAX_CANDIDATES) {
        break;
      }
    }

    const built = buildCandidatesFromFullNames(entries);
    if (built.candidates.length === 0) {
      throw new ShareableListImportError(
        'empty-list',
        `No public starred repositories were found for @${classified.username}.`,
      );
    }

    return {
      sourceType: 'github-user-stars',
      sourceTitle: groupName,
      ...built,
    };
  }

  let markdown = '';
  let sourceTitle = classified.url;

  if (classified.type === 'github-repo-readme') {
    const api = createGitHubApiService(token);
    sourceTitle = `${classified.owner}/${classified.repo}`;
    markdown = await api.getRepositoryReadme(classified.owner, classified.repo, signal);
    if (!markdown.trim()) {
      throw new ShareableListImportError(
        'empty-list',
        `Could not load README from ${classified.owner}/${classified.repo}.`,
      );
    }
  } else if (classified.type === 'github-markdown-blob') {
    const api = createGitHubApiService(token);
    sourceTitle = `${classified.owner}/${classified.repo}/${classified.path}`;
    try {
      markdown = await api.getRepositoryReadmeByPath(
        classified.owner,
        classified.repo,
        classified.path,
        signal,
        classified.ref,
      );
    } catch (error) {
      if (isAbortError(error, signal)) {
        throw error;
      }
      logger.warn(
        'shareableListImport',
        'Failed to fetch markdown blob via GitHub API, falling back to raw URL',
        {
          owner: classified.owner,
          repo: classified.repo,
          ref: classified.ref,
          path: classified.path,
          error: error instanceof Error ? error.message : String(error),
        },
      );
      markdown = '';
    }
    if (!markdown.trim()) {
      const encodedPath = classified.path.split('/').map(encodeURIComponent).join('/');
      const rawFallbackUrl = `https://raw.githubusercontent.com/${classified.owner}/${classified.repo}/${encodeURIComponent(classified.ref)}/${encodedPath}`;
      markdown = await fetchRemoteMarkdownText(rawFallbackUrl, signal);
    }
  } else {
    markdown = await fetchRemoteMarkdownText(classified.url, signal);
  }

  const extracted = extractGroupedRepositoryCandidates(markdown, {
    maxCandidates: SHAREABLE_LIST_MAX_CANDIDATES,
  });
  const validCandidates = extracted.candidates.filter(
    (candidate) => candidate.status === 'pending',
  );
  if (validCandidates.length === 0) {
    throw new ShareableListImportError(
      'empty-list',
      'No GitHub repository links were found in this Markdown document.',
    );
  }

  return {
    sourceType: classified.type,
    sourceTitle,
    candidates: validCandidates,
    duplicates: extracted.stats.duplicates,
    groups: extracted.groups,
  };
}

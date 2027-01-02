import { createGitHubApiService, createGitHubListsApiService } from './githubApiFactory';
import {
  classifyImportSourceUrl,
  extractGroupedRepositoryCandidates,
  type GroupedImportedRepositoryCandidate,
  type ImportSourceClassification,
} from '../utils/repositoryImport';
import { logger } from './logger';

export const SHAREABLE_LIST_MAX_CANDIDATES = 500;
export const SHAREABLE_LIST_MAX_MARKDOWN_BYTES = 10 * 1024 * 1024;
export const SHAREABLE_LIST_MAX_BLOB_REF_CANDIDATES = 6;
const USER_STARS_PER_PAGE = 100;
const USER_STARS_MAX_PAGES = 5;

export type ShareableListImportErrorCode =
  'unsupported-url' | 'list-not-found' | 'empty-list' | 'fetch-failed' | 'response-too-large';

export interface ShareableListImportResult {
  sourceType: Exclude<ImportSourceClassification['type'], 'unknown'>;
  sourceTitle: string;
  candidates: GroupedImportedRepositoryCandidate[];
  duplicates: number;
  groups: string[];
}

export class ShareableListImportError extends Error {
  readonly code: ShareableListImportErrorCode;

  constructor(code: ShareableListImportErrorCode, message: string) {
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
  if (error instanceof Error && (error.name === 'AbortError' || error.message === 'Aborted')) {
    return true;
  }
  return false;
}

function isNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { status?: unknown; statusCode?: unknown };
  if (typeof candidate.status === 'number') {
    return candidate.status === 404;
  }
  if (typeof candidate.statusCode === 'number') {
    return candidate.statusCode === 404;
  }
  return (
    error instanceof Error &&
    (/\b404\b/.test(error.message) || /\bnot\s+found\b/i.test(error.message))
  );
}

function cancelStreamBestEffort(
  target: { cancel?: () => Promise<unknown> } | null | undefined,
): void {
  if (!target || typeof target.cancel !== 'function') return;
  try {
    void Promise.resolve(target.cancel()).catch(() => {});
  } catch {
    // ignore synchronous cancel errors
  }
}

function encodeGitHubPathSegments(value: string): string {
  return value.split('/').map(encodeURIComponent).join('/');
}

/**
 * 为 `github.com/{owner}/{repo}/blob/{ref}/{path...}` 生成候选 `(ref, path)` 拆分列表。
 * 首选单段 `ref`（如 `main`），当分支名包含 `/`（如 `feature/my-list`、`release/v2/docs`）时，
 * 依次将路径前缀并入 `ref`，并在 `maxCandidates` 上限内完成消歧。
 */
export function buildBlobRefPathCandidates(
  initialRef: string,
  initialPath: string,
  maxCandidates: number = SHAREABLE_LIST_MAX_BLOB_REF_CANDIDATES,
): Array<{ ref: string; path: string }> {
  const pathSegments = initialPath.split('/').filter(Boolean);
  if (pathSegments.length === 0) {
    return [{ ref: initialRef, path: initialPath }];
  }

  const limit = Math.max(1, Math.min(pathSegments.length, maxCandidates));
  const candidates: Array<{ ref: string; path: string }> = [];

  for (let i = 0; i < limit; i += 1) {
    const ref = i === 0 ? initialRef : [initialRef, ...pathSegments.slice(0, i)].join('/');
    const path = pathSegments.slice(i).join('/');
    candidates.push({ ref, path });
  }

  return candidates;
}

/**
 * 拉取任意远程 Markdown 文本（纯本地客户端，不做任何 SSRF/IP/协议/重定向限制）。
 * 通过预检 `Content-Length` 与流式 `ReadableStream.getReader()` 累计字节数，
 * 在超过 `maxBytes` 硬性上限时立即取消流并中止请求，防止超大响应体导致内存膨胀或 OOM。
 */
async function fetchRemoteMarkdownText(
  url: string,
  signal?: AbortSignal,
  maxBytes: number = SHAREABLE_LIST_MAX_MARKDOWN_BYTES,
): Promise<string> {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const controller = new AbortController();
  const handleExternalAbort = () => {
    controller.abort();
  };
  signal?.addEventListener('abort', handleExternalAbort, { once: true });

  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
    });
    if (!response.ok) {
      cancelStreamBestEffort(response.body);
      throw new ShareableListImportError(
        'fetch-failed',
        `Failed to fetch Markdown (${response.status} ${response.statusText})`,
      );
    }

    const contentLengthHeader = response.headers?.get('content-length')?.trim();
    if (contentLengthHeader && /^\d+$/.test(contentLengthHeader)) {
      const declaredBytes = Number(contentLengthHeader);
      if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
        controller.abort();
        cancelStreamBestEffort(response.body);
        throw new ShareableListImportError(
          'response-too-large',
          `Remote Markdown exceeds the ${maxBytes} byte limit (Content-Length: ${declaredBytes}).`,
        );
      }
    }

    if (!response.body || typeof response.body.getReader !== 'function') {
      controller.abort();
      cancelStreamBestEffort(response.body);
      throw new ShareableListImportError(
        'fetch-failed',
        'Streaming response body is unavailable; cannot enforce byte size limit.',
      );
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    const chunks: string[] = [];
    let totalBytes = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;

        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          controller.abort();
          cancelStreamBestEffort(reader);
          throw new ShareableListImportError(
            'response-too-large',
            `Remote Markdown exceeds the ${maxBytes} byte limit.`,
          );
        }

        chunks.push(decoder.decode(value, { stream: true }));
      }
      chunks.push(decoder.decode());
      return chunks.join('');
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // ignore releaseLock errors when reader is already closed/canceled
      }
    }
  } finally {
    signal?.removeEventListener('abort', handleExternalAbort);
  }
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
    const refPathCandidates = buildBlobRefPathCandidates(classified.ref, classified.path);
    sourceTitle = `${classified.owner}/${classified.repo}/${classified.path}`;

    for (let index = 0; index < refPathCandidates.length; index += 1) {
      if (index > 0 && signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const candidate = refPathCandidates[index];
      try {
        markdown =
          (await api.getRepositoryReadmeByPath(
            classified.owner,
            classified.repo,
            candidate.path,
            signal,
            candidate.ref,
            { throwOnError: true },
          )) ?? '';
      } catch (error) {
        if (isAbortError(error, signal) || !isNotFoundError(error)) {
          throw error;
        }
        logger.warn(
          'shareableListImport',
          'Markdown blob candidate not found via GitHub API, trying next candidate or raw URL',
          {
            owner: classified.owner,
            repo: classified.repo,
            ref: candidate.ref,
            path: candidate.path,
            error: error instanceof Error ? error.message : String(error),
          },
        );
        markdown = '';
      }

      if (markdown.trim()) {
        sourceTitle = `${classified.owner}/${classified.repo}/${candidate.path}`;
        break;
      }
    }

    if (!markdown.trim()) {
      const encodedRef = encodeGitHubPathSegments(classified.ref);
      const encodedPath = encodeGitHubPathSegments(classified.path);
      const rawFallbackUrl = `https://raw.githubusercontent.com/${classified.owner}/${classified.repo}/${encodedRef}/${encodedPath}`;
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

import type {
  DiscoveryChannelId,
  DiscoveryRepo,
  ExternalFeedKind,
  PaginatedDiscoveryRepositories,
} from '../types';
import {
  isGitHubAbortError,
  isGitHubRateLimitError,
  type GitHubApiService,
  type GitHubRepoDetailRead,
} from './githubApi';
import { logger } from './logger';
import { normalizeDiscoveryFeedUrl, parseDiscoveryFeedRepositories } from '../utils/discoveryFeeds';
import { parseDiscoveryRssRepositories } from '../utils/discoveryRss';

const MAX_RESPONSE_BYTES = 128_000;
const FEED_TIMEOUT_MS = 15_000;
const REST_FALLBACK_CONCURRENCY = 5;

/** Fetch a feed body with a deadline that covers headers and full streamed reading, capped in size. */
async function fetchFeedBytes(url: string): Promise<Uint8Array> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FEED_TIMEOUT_MS);
  try {
    let response: Response;
    try {
      response = await fetch(url, {
        headers: { Accept: 'application/json, application/rss+xml, application/xml, text/xml' },
        credentials: 'omit',
        signal: controller.signal,
      });
    } catch {
      if (controller.signal.aborted) throw new Error('Feed request timed out');
      throw new Error('Could not read the feed. Check its URL and browser CORS permissions.');
    }
    if (!response.ok) throw new Error(`Feed request failed: ${response.status}`);
    if (Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES)
      throw new Error('Feed response is too large');

    const reader = response.body?.getReader();
    if (!reader) throw new Error('Feed did not return valid JSON');
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_RESPONSE_BYTES) throw new Error('Feed response is too large');
        chunks.push(value);
      }
    } catch (error) {
      if (controller.signal.aborted) throw new Error('Feed request timed out');
      throw error;
    } finally {
      reader.releaseLock();
      if (size > MAX_RESPONSE_BYTES) void response.body?.cancel().catch(() => undefined);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  } finally {
    clearTimeout(timeout);
  }
}

/** Validate the public JSON feed before it can be saved as a channel. */
export async function readExternalDiscoveryFeed(sourceUrl: string): Promise<string[]> {
  const url = normalizeDiscoveryFeedUrl(sourceUrl);
  if (!url) throw new Error('A feed must use a valid HTTPS URL');
  const bytes = await fetchFeedBytes(url);
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error('Feed did not return valid JSON');
  }
  return parseDiscoveryFeedRepositories(payload);
}

/** Validate the public RSS/Atom feed before it can be saved as a channel. */
export async function readExternalDiscoveryRssFeed(sourceUrl: string): Promise<string[]> {
  const url = normalizeDiscoveryFeedUrl(sourceUrl);
  if (!url) throw new Error('A feed must use a valid HTTPS URL');
  const bytes = await fetchFeedBytes(url);
  return parseDiscoveryRssRepositories(new TextDecoder().decode(bytes));
}

async function fetchExternalFeedDetailsViaRest(
  names: string[],
  api: GitHubApiService,
  signal?: AbortSignal,
): Promise<Map<string, GitHubRepoDetailRead | null>> {
  const details = new Map<string, GitHubRepoDetailRead | null>();
  for (let start = 0; start < names.length; start += REST_FALLBACK_CONCURRENCY) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const slice = names.slice(start, start + REST_FALLBACK_CONCURRENCY);
    const batch = await Promise.all(
      slice.map(async (fullName) => {
        const [owner, repo] = fullName.split('/');
        if (!owner || !repo) return [fullName.toLowerCase(), null] as const;
        try {
          return [
            fullName.toLowerCase(),
            await api.getRepositoryDetails(owner, repo, signal),
          ] as const;
        } catch (error) {
          if (signal?.aborted || isGitHubAbortError(error) || isGitHubRateLimitError(error)) {
            throw error;
          }
          return [fullName.toLowerCase(), null] as const;
        }
      }),
    );
    for (const [key, detail] of batch) {
      details.set(key, detail);
    }
  }
  return details;
}

/** Resolve feed links through the existing GitHub API, keeping the feed itself read-only. */
export async function loadExternalDiscoveryFeed(
  sourceUrl: string,
  channelId: DiscoveryChannelId,
  api: GitHubApiService,
  kind: ExternalFeedKind = 'json',
  signal?: AbortSignal,
): Promise<PaginatedDiscoveryRepositories> {
  const names =
    kind === 'rss'
      ? await readExternalDiscoveryRssFeed(sourceUrl)
      : await readExternalDiscoveryFeed(sourceUrl);
  if (names.length === 0) {
    return { repos: [], hasMore: false, nextPageIndex: 2, totalCount: 0 };
  }
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  let details: Map<string, GitHubRepoDetailRead | null> | null = null;
  const canUseGraphQL =
    typeof api.graphqlFetchRepositories === 'function' &&
    (typeof api.canUseGraphQL !== 'function' || api.canUseGraphQL());

  if (canUseGraphQL) {
    try {
      details = await api.graphqlFetchRepositories(names, { signal });
    } catch (error) {
      if (signal?.aborted || isGitHubAbortError(error) || isGitHubRateLimitError(error)) {
        throw error;
      }
      logger.warn(
        'externalDiscoveryFeed',
        'GraphQL batch enrichment failed, falling back to REST',
        error,
      );
    }
  }

  if (!details) {
    details = await fetchExternalFeedDetailsViaRest(names, api, signal);
  } else {
    // GraphQL 的 repository(owner:, name:) 不跟随仓库改名（REST 会 301 到新名），
    // 改名/迁移后的仓库在批量里只拿到 null。这些旧链接在用户 feed 里仍然有效，
    // 再走一次 REST 补回，否则整条记录会被静默丢弃（每个 null 至多多一次请求，
    // 条目本身已由解析器去重并按 owner/repo 校验、上限 30 条）。
    const resolved = details;
    const unresolved = names.filter((fullName) => !resolved.get(fullName.toLowerCase()));
    const quotaTooLowForRecovery = typeof api.isRateLimitLow === 'function' && api.isRateLimitLow();
    if (unresolved.length > 0 && !quotaTooLowForRecovery) {
      try {
        const recovered = await fetchExternalFeedDetailsViaRest(unresolved, api, signal);
        for (const [key, detail] of recovered) {
          if (detail) resolved.set(key, detail);
        }
      } catch (error) {
        // 复核只是补救，失败不应丢掉已经批量解析成功的条目；用户中止仍要向上抛。
        if (signal?.aborted || isGitHubAbortError(error)) throw error;
        logger.warn(
          'externalDiscoveryFeed',
          'REST recovery for unresolved feed entries failed',
          error,
        );
      }
    }
  }

  const repos: DiscoveryRepo[] = [];
  for (const fullName of names) {
    const detail = details.get(fullName.toLowerCase());
    if (detail)
      repos.push({ ...detail, rank: repos.length + 1, channel: channelId, platform: 'All' });
  }
  if (names.length > 0 && repos.length === 0)
    throw new Error('None of the feed repositories could be loaded from GitHub');
  return { repos, hasMore: false, nextPageIndex: 2, totalCount: repos.length };
}

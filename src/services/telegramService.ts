/**
 * Telegram 频道数据服务（自研抓取器，直连 t.me 公开网页预览，不依赖第三方实例）。
 *
 * 数据管道：传输层（Electron 主进程 IPC 或 fullstack 服务端路由）代抓
 * https://t.me/s/<name> 公开预览 HTML → DOMParser 解析消息块（消息 ID 取自
 * data-post，正文在 tgme_widget_message_text，发布时间取 time[datetime]）→
 * 正文与链接预览中提取 GitHub 仓库链接（复用周刊提取规则）→ 按
 * `<channel>/<id>` 去重增量合并 → 仓库详情补全（GraphQL 批量优先，REST 逐仓
 * 回退）→ 独立 IndexedDB 持久化 → 按消息时间倒序分页切片。
 *
 * 分页模型（2026-09 实测）：公开预览页每页返回最新起的 20 条消息，页内
 * <link rel="prev" href="?before=N"> 指向更早一页（before=N 返回 id < N 的
 * 消息），rel=prev 消失即频道历史取尽。与 X 频道不同，这里是真实的服务端
 * 翻页：每个"加载更多"对每个未取尽的关注频道拉取一页，游标（含取尽标记）
 * 随消息原子落盘跨会话续传；page 1 刷新始终重抓最新页且不回退已推进的
 * 游标。60 秒水位只用于 page 1 去抖，不拦"加载更多"（点了就该翻页）。
 * 纯浏览器（静态部署）受 CORS 限制不可用，需桌面版或服务端模式。
 */

import type {
  DiscoveryChannelId,
  DiscoveryRepo,
  PaginatedDiscoveryRepositories,
  TelegramFollow,
} from '../types';
import { logger } from './logger';
import { fetchTelegramChannelViaDesktop } from './electronProxy';
import type { GitHubApiService } from './githubApi';
import { extractRepoFullNames } from './weeklyIssuesService';
import {
  createExclusiveSyncRunner,
  enrichRepos,
  fetchHtmlViaDesktopOrBackend,
  followsSignatureOf,
  isAbortError,
  isRecentlySynced,
  isStalledCursorError,
  isUpstreamRateLimitError,
  markPersistenceError,
  markStalledCursorError,
  reposNeedingDetail,
  runWithConcurrency,
  sleep,
  type DiscoverySyncStatusCallback,
} from './discoverySyncShared';
import {
  telegramStorage,
  type TelegramStoredMessage,
  type TelegramStoredRepo,
  type TelegramSyncMeta,
} from './telegramStorage';

export { reposNeedingDetail };

const TELEGRAM_CHANNEL: DiscoveryChannelId = 'telegram';
/** 频道每页卡片数（UI 分页窗口） */
export const TELEGRAM_CARD_PAGE_SIZE = 20;
/** 多频道抓取有界并发上限 */
export const TELEGRAM_SYNC_CONCURRENCY = 3;
/** 触发上游限流时的退避时长 */
const RATE_LIMIT_BACKOFF_MS = 500;

type StatusCallback = DiscoverySyncStatusCallback;

export const isValidTelegramChannel = (channel: string): boolean =>
  /^[A-Za-z0-9_]{3,64}$/.test(channel);

export type TelegramChannelTransport = (channel: string, before?: string) => Promise<string>;

/**
 * 传输层：抓取 t.me/s/<name> 公开预览 HTML（before 为上一页游标）。桌面端走
 * 主进程 IPC（跟随应用代理），失败时回退 fullstack 服务端路由；两者都不可用
 * 时抛错（纯浏览器模式不支持）。
 */
export const defaultTelegramChannelTransport: TelegramChannelTransport = async (
  channel,
  before,
) => {
  const suffix = before ? `?before=${encodeURIComponent(before)}` : '';
  return fetchHtmlViaDesktopOrBackend({
    canUseDesktop: () =>
      typeof window !== 'undefined' && Boolean(window.electronAPI?.telegramFetchChannel),
    fetchViaDesktop: () => fetchTelegramChannelViaDesktop(channel, before),
    backendPath: `/telegram/channel/${encodeURIComponent(channel)}${suffix}`,
    backendFailedMessage: (status) => `服务端抓取 t.me 失败 (${status})`,
    unsupportedModeMessage:
      '当前运行模式不支持 Telegram 频道抓取：需要桌面版（Electron）或服务端模式',
  });
};

/**
 * 解析 t.me/s/<name> 公开预览页：消息 + 下一页游标。服务消息（如"频道创建"）
 * 无正文，自然跳过；纯媒体消息无正文但可能在链接预览里带仓库链接，照样
 * 收录为仓库来源。正文中相对链接（?q=、/s/）改写为 t.me 绝对地址，供离线
 * 渲染时点击。
 */
export function parseTelegramChannelHtml(
  html: string,
  channel: string,
): { messages: TelegramStoredMessage[]; nextCursor: string | null; exhausted: boolean } {
  const doc = new DOMParser().parseFromString(html, 'text/html');

  // <link rel="prev" href="/s/<name>?before=N"> 是官方翻页锚点；缺失即取尽
  const prevHref = doc.querySelector('link[rel="prev"]')?.getAttribute('href') ?? null;
  const prevBefore = prevHref?.match(/[?&]before=(\d+)/)?.[1] ?? null;

  const displayName =
    doc.querySelector('.tgme_widget_message_owner_name span')?.textContent?.trim() ||
    doc.querySelector('meta[property="og:title"]')?.getAttribute('content')?.trim() ||
    channel;

  const messages: TelegramStoredMessage[] = [];
  const blocks = doc.querySelectorAll('.tgme_widget_message[data-post]');
  for (const block of blocks) {
    const post = block.getAttribute('data-post') ?? '';
    const slashIndex = post.indexOf('/');
    if (slashIndex <= 0) continue;
    const postChannel = post.slice(0, slashIndex);
    const messageId = post;
    const timeEl = block.querySelector('time[datetime]');
    const datetime = timeEl?.getAttribute('datetime') ?? '';
    const createdAt =
      datetime && Number.isFinite(Date.parse(datetime))
        ? new Date(datetime).toISOString()
        : new Date(0).toISOString();

    const textEl = block.querySelector('.tgme_widget_message_text');
    let content = '';
    if (textEl) {
      // 相对链接改写为绝对地址（?q= 是频道内话题搜索，/开头是站内路径）
      for (const anchor of textEl.querySelectorAll('a[href]')) {
        const href = anchor.getAttribute('href');
        if (href && /^[?/]/.test(href) && !href.startsWith('//')) {
          anchor.setAttribute(
            'href',
            href.startsWith('/') ? `https://t.me${href}` : `https://t.me/${channel}${href}`,
          );
        }
      }
      content = textEl.innerHTML.trim();
    }
    // 链接预览卡（无正文的纯分享消息也可能命中仓库链接）
    const previewHrefs = [
      ...block.querySelectorAll(
        '.tgme_widget_message_link_preview a[href], a.tgme_widget_message_link_preview[href]',
      ),
    ].map((anchor) => anchor.getAttribute('href') ?? '');
    const repoFullNames = [
      ...new Set([content, ...previewHrefs].flatMap((part) => extractRepoFullNames(part))),
    ].map((fullName) => fullName.toLowerCase());

    messages.push({
      messageId,
      channel: postChannel,
      displayName,
      content,
      htmlUrl: `https://t.me/${postChannel}/${messageId.slice(postChannel.length + 1)}`,
      createdAt,
      repoFullNames,
    });
  }

  return {
    messages,
    nextCursor: prevBefore,
    exhausted: prevBefore === null,
  };
}

/**
 * 处理一轮解析结果：新消息进内存映射并登记，消息涉及的仓库 upsert
 * （原贴指向发布时间最新的消息），返回本轮需要补全详情的仓库键。
 */
export function ingestFeedMessages(
  feed: TelegramStoredMessage[],
  messages: Map<string, TelegramStoredMessage>,
  repos: Map<string, TelegramStoredRepo>,
): { newMessages: TelegramStoredMessage[]; pendingRepoKeys: Set<string> } {
  const newMessages: TelegramStoredMessage[] = [];
  const pendingRepoKeys = new Set<string>();
  for (const message of feed) {
    const existing = messages.get(message.messageId);
    if (existing) {
      const sameRepos =
        existing.repoFullNames.length === message.repoFullNames.length &&
        existing.repoFullNames.every((name, idx) => name === message.repoFullNames[idx]);
      const isIdentical =
        existing.content === message.content &&
        existing.displayName === message.displayName &&
        sameRepos;
      if (isIdentical) continue;

      // 若已存消息被编辑且删除了原有关联仓库，重新计算对应仓库的来源消息归属
      const newRepoKeys = new Set(message.repoFullNames);
      for (const oldKey of existing.repoFullNames) {
        if (!newRepoKeys.has(oldKey)) {
          const repo = repos.get(oldKey);
          if (repo && repo.sourceMessageId === message.messageId) {
            let latestOtherMsg: TelegramStoredMessage | null = null;
            for (const otherMsg of messages.values()) {
              if (
                otherMsg.messageId !== message.messageId &&
                otherMsg.repoFullNames.includes(oldKey)
              ) {
                if (!latestOtherMsg || otherMsg.createdAt > latestOtherMsg.createdAt) {
                  latestOtherMsg = otherMsg;
                }
              }
            }
            if (latestOtherMsg) {
              repo.sourceMessageId = latestOtherMsg.messageId;
              repo.messageCreatedAt = latestOtherMsg.createdAt;
            } else {
              repos.delete(oldKey);
            }
          }
        }
      }
    }

    messages.set(message.messageId, message);
    newMessages.push(message);

    for (const key of message.repoFullNames) {
      const repo = repos.get(key);
      if (!repo) {
        repos.set(key, {
          fullName: key,
          detail: null,
          lastFetchedAt: '',
          sourceMessageId: message.messageId,
          messageCreatedAt: message.createdAt,
        });
      } else if (
        message.createdAt >= repo.messageCreatedAt ||
        repo.sourceMessageId === message.messageId
      ) {
        repo.sourceMessageId = message.messageId;
        repo.messageCreatedAt = message.createdAt;
      }
      pendingRepoKeys.add(key);
    }
  }
  return { newMessages, pendingRepoKeys };
}

/** 由已补全详情的仓库构建频道卡片（未补全详情的条目暂不展示）。 */
export function buildTelegramDiscoveryRepos(
  messages: Map<string, TelegramStoredMessage>,
  repos: Map<string, TelegramStoredRepo>,
  channels: string[],
): DiscoveryRepo[] {
  const channelSet = new Set(channels.map((channel) => channel.toLowerCase()));
  const list: DiscoveryRepo[] = [];
  for (const repo of repos.values()) {
    if (!repo.detail) continue;
    const message = messages.get(repo.sourceMessageId);
    if (!message || !channelSet.has(message.channel.toLowerCase())) continue;
    list.push({
      ...repo.detail,
      rank: 0,
      channel: TELEGRAM_CHANNEL,
      platform: 'All',
      telegram: {
        messageId: message.messageId,
        channel: message.channel,
        displayName: message.displayName,
        content: message.content,
        html_url: message.htmlUrl,
        createdAt: message.createdAt,
      },
    });
  }
  list.sort((a, b) => (b.telegram?.createdAt ?? '').localeCompare(a.telegram?.createdAt ?? ''));
  list.forEach((repo, index) => {
    repo.rank = index + 1;
  });
  return list;
}

const syncRunner = createExclusiveSyncRunner();

/**
 * 中止并等待当前正在运行的 Telegram 频道同步完成。
 * 主要用于数据管理面板清理缓存前调用，防止并发写入导致清理后脏数据重新落盘。
 */
export function abortTelegramSync(): Promise<void> {
  return syncRunner.abort();
}

/** 仍有历史页可拉的频道（pages 无记录视为未翻过页） */
const channelsWithMore = (meta: TelegramSyncMeta, channels: string[]): string[] =>
  channels.filter((channel) => {
    const state = meta.pages[channel.toLowerCase()];
    return !state || !state.exhausted;
  });

type TelegramChannelFetchResult =
  | {
      ok: true;
      channel: string;
      before: string | null;
      parsed: { messages: TelegramStoredMessage[]; nextCursor: string | null; exhausted: boolean };
    }
  | {
      ok: false;
      channel: string;
      error: unknown;
    };

/**
 * 单频道一页的网络抓取与解析（纯读无存储写入，供并发工作池调用）。
 * 游标停滞与取消错误作为致命错误上抛；普通抓取/解析失败由调用方记录跳过。
 */
async function fetchAndParseChannelPage(
  channel: string,
  before: string | null,
  transport: TelegramChannelTransport,
  signal: AbortSignal,
): Promise<{ messages: TelegramStoredMessage[]; nextCursor: string | null; exhausted: boolean }> {
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const html = await transport(channel, before ?? undefined);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const parsed = parseTelegramChannelHtml(html, channel);
  if (before && parsed.nextCursor === before) {
    throw markStalledCursorError(
      new Error(`Telegram 分页游标未前进（@${channel} before=${before}）`),
    );
  }
  return parsed;
}

/**
 * 频道抓取入口（refreshChannel 调用）：
 * - page 1（手动刷新/首次进入）：距上次同步超 60 秒时，逐频道重抓最新页
 *   （增量，已知消息按 `<channel>/<id>` 跳过），新触达仓库批量补全详情；
 * - page N（加载更多）：对每个未取尽的频道按落盘游标拉取下一页（一次点击
 *   每频道翻一页），随后整体重建切片；频道全部取尽后纯切片直至缓存耗尽。
 * 每页返回累积前缀（前 page × 20 张卡片，调用方整体替换），因为 page 1
 * 刷新新增的卡片会落进已消费的窗口内，append 切片永远补不到。
 */
export async function syncTelegramChannel(
  api: GitHubApiService,
  page: number,
  follows: TelegramFollow[],
  onStatus: StatusCallback,
  transport: TelegramChannelTransport = defaultTelegramChannelTransport,
): Promise<PaginatedDiscoveryRepositories> {
  const channels = [
    ...new Set(
      follows.map((follow) => follow.channel).filter((channel) => isValidTelegramChannel(channel)),
    ),
  ];
  if (channels.length === 0) {
    return { repos: [], hasMore: false, nextPageIndex: page + 1, totalCount: 0 };
  }

  const windowEnd = page * TELEGRAM_CARD_PAGE_SIZE;
  const signature = followsSignatureOf(channels);
  const meta0 = await telegramStorage.getSyncMeta();
  const recent = isRecentlySynced(meta0, signature);
  // 预读快照：不触网时直接复用为结算数据，避免同一次调用里重复全量遍历
  let snapshot: {
    messages: Map<string, TelegramStoredMessage>;
    repos: Map<string, TelegramStoredRepo>;
  } | null = null;
  let needsSync = page <= 1 && !recent;
  if (!needsSync) {
    const [messages, repos] = await Promise.all([
      telegramStorage.getAllMessages(),
      telegramStorage.getAllRepos(),
    ]);
    snapshot = { messages, repos };
    if (page > 1) {
      needsSync = channelsWithMore(meta0, channels).length > 0;
    }
  }

  if (needsSync) {
    await syncRunner.run(async (signal) => {
      // 上一轮可能已落盘新数据，重读最新状态
      const meta = await telegramStorage.getSyncMeta();
      if (page <= 1 && isRecentlySynced(meta, signature)) return;
      meta.followsSignature = signature;
      const messages = await telegramStorage.getAllMessages();
      const repos = await telegramStorage.getAllRepos();

      const touchedRepoKeys = new Set<string>();
      const mergedMessageById = new Map<string, TelegramStoredMessage>();
      let succeeded = 0;
      let firstError: unknown = null;
      // page N 只翻未取尽的频道；page 1 始终重抓全部频道最新页
      const targets = page <= 1 ? channels : channelsWithMore(meta, channels);
      const fetchedResults = new Array<TelegramChannelFetchResult | undefined>(targets.length);

      const touchedRepos = () =>
        [...touchedRepoKeys]
          .map((key) => repos.get(key))
          .filter((repo): repo is TelegramStoredRepo => Boolean(repo));

      const mergeFetchedChannels = (): void => {
        for (const item of fetchedResults) {
          if (!item) continue;
          if (!item.ok) {
            firstError = firstError ?? item.error;
            continue;
          }
          const key = item.channel.toLowerCase();
          const known = meta.pages[key];
          if (item.before === null) {
            // page 1 刷新：游标只在从未翻过页时初始化，绝不回退已推进的位置
            if (!known) {
              meta.pages[key] = {
                cursor: item.parsed.nextCursor,
                exhausted: item.parsed.exhausted,
              };
            }
          } else {
            meta.pages[key] = {
              cursor: item.parsed.nextCursor,
              exhausted: item.parsed.exhausted,
            };
          }
          const { newMessages, pendingRepoKeys } = ingestFeedMessages(
            item.parsed.messages,
            messages,
            repos,
          );
          for (const message of newMessages) mergedMessageById.set(message.messageId, message);
          for (const repoKey of pendingRepoKeys) touchedRepoKeys.add(repoKey);
          succeeded += 1;
        }
      };

      if (targets.length > 0) {
        onStatus?.({ phase: 'syncing', current: 0, total: targets.length });
      }
      const isFatalFetchError = (error: unknown): boolean =>
        isAbortError(error) || isStalledCursorError(error);

      try {
        await runWithConcurrency(
          targets,
          async (channel, index) => {
            const before = page <= 1 ? null : (meta.pages[channel.toLowerCase()]?.cursor ?? null);
            try {
              const parsed = await fetchAndParseChannelPage(channel, before, transport, signal);
              fetchedResults[index] = { ok: true, channel, before, parsed };
            } catch (error) {
              if (isFatalFetchError(error)) throw error;
              // 抓取/解析失败只跳过该频道（频道不可达/网络抖动不拖垮整轮）
              logger.warn('telegram', `Channel page fetch failed for @${channel}`, error);
              fetchedResults[index] = { ok: false, channel, error };
              if (isUpstreamRateLimitError(error) && !signal.aborted) {
                await sleep(RATE_LIMIT_BACKOFF_MS);
              }
            }
          },
          {
            concurrency: TELEGRAM_SYNC_CONCURRENCY,
            signal,
            isFatalError: isFatalFetchError,
            onItemSettled: (completed, total) => {
              onStatus?.({ phase: 'syncing', current: completed, total });
            },
          },
        );
      } catch (error) {
        if (isAbortError(error)) {
          mergeFetchedChannels();
          if (succeeded > 0) {
            // 中止保底落盘：保留已完成抓取的频道数据与游标，但不推进 lastSyncedAt 水位
            await telegramStorage.saveSyncBatch({
              messages: [...mergedMessageById.values()],
              repos: touchedRepos(),
              meta,
            });
          }
        }
        throw error;
      }

      mergeFetchedChannels();
      if (succeeded === 0 && targets.length > 0) {
        throw firstError instanceof Error
          ? firstError
          : new Error('Telegram 频道抓取失败：所有频道均不可达');
      }

      // 合并多频道抓取结果后单事务落盘（消息+仓库+游标，水位此时不推进）
      try {
        await telegramStorage.saveSyncBatch({
          messages: [...mergedMessageById.values()],
          repos: touchedRepos(),
          meta,
        });
      } catch (error) {
        if (isAbortError(error)) throw error;
        throw markPersistenceError(error);
      }

      const enrichTargets = reposNeedingDetail(repos, touchedRepoKeys, Date.now());
      try {
        await enrichRepos(api, enrichTargets, onStatus, {
          loggerCategory: 'telegram',
          signal,
        });
        // 成功路径：详情与水位同一事务提交——若失败回滚，下轮会重抓而不是
        // 带着新水位跳过、把缺详情的仓库晾到 TTL 才补
        meta.lastSyncedAt = new Date().toISOString();
        await telegramStorage.saveSyncBatch({ messages: [], repos: touchedRepos(), meta });
      } catch (error) {
        if (isAbortError(error)) {
          // 取消：保留已获取的详情，但不推进水位（下轮继续补全）
          await telegramStorage.saveSyncBatch({ messages: [], repos: touchedRepos(), meta });
        }
        // 限流/令牌错误：不提交部分或降级详情，也不推进水位
        throw error;
      }
    }, onStatus);
  }

  // 触网轮次内部已有原子落盘，结算读最新；未触网轮次复用预读快照
  const settled = needsSync
    ? {
        messages: await telegramStorage.getAllMessages(),
        repos: await telegramStorage.getAllRepos(),
      }
    : snapshot!;
  const settledMeta = await telegramStorage.getSyncMeta();
  const accumulated = buildTelegramDiscoveryRepos(settled.messages, settled.repos, channels);
  const allExhausted = channelsWithMore(settledMeta, channels).length === 0;
  return {
    repos: accumulated.slice(0, windowEnd),
    hasMore: allExhausted ? accumulated.length > windowEnd : true,
    nextPageIndex: page + 1,
    totalCount: accumulated.length,
  };
}

/** 设置弹窗"测试连接"：真实抓取一个频道最新页并解析，返回可验证的结果。 */
export async function probeTelegramSource(
  channel: string,
  transport: TelegramChannelTransport = defaultTelegramChannelTransport,
): Promise<{ ok: boolean; messageCount?: number; repoCount?: number; error?: string }> {
  if (!isValidTelegramChannel(channel)) {
    return { ok: false, error: '无效的频道名' };
  }
  try {
    const html = await transport(channel);
    const parsed = parseTelegramChannelHtml(html, channel);
    if (parsed.messages.length === 0) {
      return {
        ok: false,
        error: '未解析到公开消息：频道可能不存在、已转为私有，或没有公开消息',
      };
    }
    return {
      ok: true,
      messageCount: parsed.messages.length,
      repoCount: parsed.messages.reduce((sum, message) => sum + message.repoFullNames.length, 0),
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

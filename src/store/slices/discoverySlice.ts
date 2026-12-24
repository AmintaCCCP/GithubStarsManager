import type { AppStoreSlice } from '../types';
import { normalizeXTweetAuth, normalizeXTweetHandleInput } from '../../utils/xTweetFollows';
import { normalizeTelegramChannelInput } from '../../utils/telegramFollows';
import {
  saveEncryptedXAuthViaDesktop,
  clearEncryptedXAuthViaDesktop,
} from '../../services/electronProxy';
import { logger } from '../../services/logger';
import { recordTrendingSnapshot } from '../../utils/trendingSnapshots';
import type { DiscoveryChannelId } from '../../types';
import {
  isExternalDiscoveryChannelId,
  normalizeDiscoveryFeedUrl,
} from '../../utils/discoveryFeeds';
import { isChannelScrapable } from '../../services/scrapeSupport';
import { createSecureId } from '../../utils/cryptoRandom';
import { matchesDiscoveryRepoIdentity } from '../../utils/repositoryIdentity';

export const createDiscoverySlice: AppStoreSlice<
  Pick<
    import('../types').AppActions,
    | 'setSelectedDiscoveryChannel'
    | 'setDiscoveryLoading'
    | 'setDiscoveryLoadingMore'
    | 'setDiscoveryError'
    | 'setDiscoveryLoadMoreError'
    | 'setDiscoveryHydrationState'
    | 'setDiscoveryRepos'
    | 'setDiscoveryLastRefresh'
    | 'updateDiscoveryRepo'
    | 'toggleDiscoveryChannel'
    | 'addExternalDiscoveryChannel'
    | 'removeExternalDiscoveryChannel'
    | 'restoreExternalDiscoveryChannel'
    | 'setDiscoveryPlatform'
    | 'setDiscoveryLanguage'
    | 'setDiscoverySortBy'
    | 'setDiscoverySortOrder'
    | 'setDiscoverySearchQuery'
    | 'setDiscoverySearchMode'
    | 'setDiscoverySearchPhase'
    | 'setDiscoverySearchPhaseDetail'
    | 'setDiscoverySearchEmptyReason'
    | 'setDiscoverySelectedTopic'
    | 'setDiscoveryHasMore'
    | 'setDiscoveryNextPage'
    | 'setDiscoveryTotalCount'
    | 'setTrendingTimeRange'
    | 'setWeeklyOnlyCollected'
    | 'setWeeklySyncStatus'
    | 'setXTweetSyncStatus'
    | 'addXTweetFollow'
    | 'removeXTweetFollow'
    | 'setXTweetAuth'
    | 'clearXTweetAuth'
    | 'setTelegramSyncStatus'
    | 'addTelegramFollow'
    | 'removeTelegramFollow'
    | 'appendDiscoveryRepos'
    | 'recordTrendingSnapshot'
  >
> = (set, get) => ({
  // Discovery actions
  setSelectedDiscoveryChannel: (selectedDiscoveryChannel) =>
    set((state) => ({
      selectedDiscoveryChannel,
      discoveryRepos: {
        ...state.discoveryRepos,
        [selectedDiscoveryChannel]: [],
      },
      discoveryNextPage: {
        ...state.discoveryNextPage,
        [selectedDiscoveryChannel]: 1,
      },
      discoveryHasMore: {
        ...state.discoveryHasMore,
        [selectedDiscoveryChannel]: false,
      },
      discoveryTotalCount: {
        ...state.discoveryTotalCount,
        [selectedDiscoveryChannel]: 0,
      },
      discoveryIsLoadingMore: {
        ...state.discoveryIsLoadingMore,
        [selectedDiscoveryChannel]: false,
      },
      discoveryError: {
        ...state.discoveryError,
        [selectedDiscoveryChannel]: null,
      },
      discoveryLoadMoreError: {
        ...state.discoveryLoadMoreError,
        [selectedDiscoveryChannel]: null,
      },
      discoveryHydrationState: {
        ...state.discoveryHydrationState,
        [selectedDiscoveryChannel]: null,
      },
    })),
  setDiscoveryLoading: (channel, loading) =>
    set((state) => ({
      discoveryIsLoading: { ...state.discoveryIsLoading, [channel]: loading },
    })),
  setDiscoveryLoadingMore: (channel, loading) =>
    set((state) => ({
      discoveryIsLoadingMore: { ...state.discoveryIsLoadingMore, [channel]: loading },
    })),
  setDiscoveryError: (channel, error) =>
    set((state) => ({
      discoveryError: { ...state.discoveryError, [channel]: error },
    })),
  setDiscoveryLoadMoreError: (channel, error) =>
    set((state) => ({
      discoveryLoadMoreError: { ...state.discoveryLoadMoreError, [channel]: error },
    })),
  setDiscoveryHydrationState: (channel, hydrationState) =>
    set((state) => ({
      discoveryHydrationState: { ...state.discoveryHydrationState, [channel]: hydrationState },
    })),
  setDiscoveryRepos: (channel, repos, append = false) =>
    set((state) => ({
      discoveryRepos: {
        ...state.discoveryRepos,
        [channel]: append ? [...(state.discoveryRepos[channel] || []), ...repos] : repos,
      },
    })),
  setDiscoveryLastRefresh: (channel, timestamp) =>
    set((state) => ({
      discoveryLastRefresh: { ...state.discoveryLastRefresh, [channel]: timestamp },
    })),
  updateDiscoveryRepo: (repo) =>
    set((state) => {
      const channel = repo.channel;
      const channelRepos = state.discoveryRepos[channel] || [];
      return {
        discoveryRepos: {
          ...state.discoveryRepos,
          [channel]: channelRepos.map((r) => (matchesDiscoveryRepoIdentity(r, repo) ? repo : r)),
        },
      };
    }),
  toggleDiscoveryChannel: (channelId) =>
    set((state) => {
      const channel = state.discoveryChannels.find((ch) => ch.id === channelId);
      // 启用判定只统计可见频道：纯浏览器模式下隐藏的 x-tweet/telegram 不算数
      const visibleEnabledCount = state.discoveryChannels.filter(
        (ch) => ch.enabled && isChannelScrapable(ch.id),
      ).length;
      if (
        !channel ||
        (channel.enabled && isChannelScrapable(channelId) && visibleEnabledCount === 1)
      ) {
        return state;
      }

      const discoveryChannels = state.discoveryChannels.map((ch) =>
        ch.id === channelId ? { ...ch, enabled: !ch.enabled } : ch,
      );
      const selectedChannelEnabled = discoveryChannels.some(
        (ch) => ch.id === state.selectedDiscoveryChannel && ch.enabled,
      );
      return {
        discoveryChannels,
        selectedDiscoveryChannel: selectedChannelEnabled
          ? state.selectedDiscoveryChannel
          : (discoveryChannels.find((ch) => ch.enabled && isChannelScrapable(ch.id))?.id ??
            state.selectedDiscoveryChannel),
      };
    }),
  addExternalDiscoveryChannel: (name, sourceInput, kind = 'json') => {
    const sourceUrl = normalizeDiscoveryFeedUrl(sourceInput);
    const trimmedName = name.trim();
    const channels = get().discoveryChannels;
    if (
      !sourceUrl ||
      !trimmedName ||
      trimmedName.length > 60 ||
      channels.filter((channel) => channel.sourceUrl).length >= 10 ||
      channels.some((channel) => channel.sourceUrl === sourceUrl)
    )
      return null;
    const id: DiscoveryChannelId = `external:${createSecureId()}`;
    set((state) => ({
      discoveryChannels: [
        ...state.discoveryChannels,
        {
          id,
          name: trimmedName,
          nameEn: trimmedName,
          icon: 'search',
          description: sourceUrl,
          sourceUrl,
          sourceKind: kind === 'rss' ? 'rss' : undefined,
          enabled: true,
        },
      ],
      selectedDiscoveryChannel: id,
    }));
    return id;
  },
  removeExternalDiscoveryChannel: (channelId) =>
    set((state) => {
      if (!isExternalDiscoveryChannelId(channelId)) return state;
      let discoveryChannels = state.discoveryChannels.filter((channel) => channel.id !== channelId);
      // 可见频道全部被停用（隐藏频道的 enabled 不算）时恢复「趋势」频道
      if (!discoveryChannels.some((channel) => channel.enabled && isChannelScrapable(channel.id))) {
        discoveryChannels = discoveryChannels.map((channel) =>
          channel.id === 'trending' ? { ...channel, enabled: true } : channel,
        );
      }
      return {
        discoveryChannels,
        selectedDiscoveryChannel:
          state.selectedDiscoveryChannel === channelId
            ? (discoveryChannels.find(
                (channel) => channel.enabled && isChannelScrapable(channel.id),
              )?.id ?? 'trending')
            : state.selectedDiscoveryChannel,
      };
    }),
  restoreExternalDiscoveryChannel: (channel, index) =>
    set((state) => {
      if (!isExternalDiscoveryChannelId(channel.id) || !channel.sourceUrl) return state;
      if (state.discoveryChannels.filter((existing) => existing.sourceUrl).length >= 10) {
        return state;
      }
      if (
        state.discoveryChannels.some(
          (existing) => existing.id === channel.id || existing.sourceUrl === channel.sourceUrl,
        )
      ) {
        return state;
      }
      const next = [...state.discoveryChannels];
      if (typeof index === 'number' && index >= 0 && index <= next.length) {
        next.splice(index, 0, channel);
      } else {
        next.push(channel);
      }
      return { discoveryChannels: next };
    }),
  setDiscoveryPlatform: (discoveryPlatform) => set({ discoveryPlatform }),
  setDiscoveryLanguage: (discoveryLanguage) => set({ discoveryLanguage }),
  setDiscoverySortBy: (discoverySortBy) => set({ discoverySortBy }),
  setDiscoverySortOrder: (discoverySortOrder) => set({ discoverySortOrder }),
  setDiscoverySearchQuery: (discoverySearchQuery) => set({ discoverySearchQuery }),
  setDiscoverySearchMode: (discoverySearchMode) => set({ discoverySearchMode }),
  // phase/detail 与 emptyReason 是会话级状态（不持久化），语义搜索开始/结束由 hook 负责清空
  setDiscoverySearchPhase: (discoverySearchPhase) => set({ discoverySearchPhase }),
  setDiscoverySearchPhaseDetail: (discoverySearchPhaseDetail) =>
    set({ discoverySearchPhaseDetail }),
  setDiscoverySearchEmptyReason: (discoverySearchEmptyReason) =>
    set({ discoverySearchEmptyReason }),
  setDiscoverySelectedTopic: (discoverySelectedTopic) => set({ discoverySelectedTopic }),
  setDiscoveryHasMore: (channel, hasMore) =>
    set((state) => ({
      discoveryHasMore: { ...state.discoveryHasMore, [channel]: hasMore },
    })),
  setDiscoveryNextPage: (channel, page) =>
    set((state) => ({
      discoveryNextPage: { ...state.discoveryNextPage, [channel]: page },
    })),
  setDiscoveryTotalCount: (channel, count) =>
    set((state) => ({
      discoveryTotalCount: { ...state.discoveryTotalCount, [channel]: count },
    })),
  setTrendingTimeRange: (range) => set({ trendingTimeRange: range }),
  setWeeklyOnlyCollected: (only) => set({ weeklyOnlyCollected: only }),
  setWeeklySyncStatus: (status) => set({ weeklySyncStatus: status }),
  setXTweetSyncStatus: (status) => set({ xTweetSyncStatus: status }),
  addXTweetFollow: (handle) =>
    set((state) => {
      const normalized = normalizeXTweetHandleInput(handle);
      if (!normalized) return {};
      const exists = state.xTweetFollows.some(
        (follow) => follow.handle.toLowerCase() === normalized.toLowerCase(),
      );
      if (exists) return {};
      return {
        xTweetFollows: [
          ...state.xTweetFollows,
          { handle: normalized, addedAt: new Date().toISOString() },
        ],
      };
    }),
  removeXTweetFollow: (handle) =>
    set((state) => ({
      xTweetFollows: state.xTweetFollows.filter(
        (follow) => follow.handle.toLowerCase() !== handle.toLowerCase(),
      ),
    })),
  setXTweetAuth: (auth) => {
    const sanitized = normalizeXTweetAuth(auth);
    if (!sanitized) {
      clearEncryptedXAuthViaDesktop().catch((err: unknown) => {
        logger.errorFromError('xAuth', 'Failed to clear encrypted X auth', err);
      });
      set((state) => ({
        xTweetAuth: null,
        xTweetAuthRevision: (state.xTweetAuthRevision ?? 0) + 1,
      }));
      return;
    }
    saveEncryptedXAuthViaDesktop(sanitized).catch((err: unknown) => {
      logger.errorFromError(
        'xAuth',
        'Failed to persist encrypted X auth to disk — auth will be lost on restart',
        err,
      );
    });
    set((state) => ({
      xTweetAuth: sanitized,
      xTweetAuthRevision: (state.xTweetAuthRevision ?? 0) + 1,
    }));
  },
  clearXTweetAuth: () => {
    clearEncryptedXAuthViaDesktop().catch((err: unknown) => {
      logger.errorFromError('xAuth', 'Failed to clear encrypted X auth', err);
    });
    set((state) => ({
      xTweetAuth: null,
      xTweetAuthRevision: (state.xTweetAuthRevision ?? 0) + 1,
    }));
  },
  setTelegramSyncStatus: (status) => set({ telegramSyncStatus: status }),
  addTelegramFollow: (channel) =>
    set((state) => {
      const normalized = normalizeTelegramChannelInput(channel);
      if (!normalized) return {};
      const exists = state.telegramFollows.some(
        (follow) => follow.channel.toLowerCase() === normalized.toLowerCase(),
      );
      if (exists) return {};
      return {
        telegramFollows: [
          ...state.telegramFollows,
          { channel: normalized, addedAt: new Date().toISOString() },
        ],
      };
    }),
  removeTelegramFollow: (channel) =>
    set((state) => ({
      telegramFollows: state.telegramFollows.filter(
        (follow) => follow.channel.toLowerCase() !== channel.toLowerCase(),
      ),
    })),
  appendDiscoveryRepos: (channel, repos) =>
    set((state) => ({
      discoveryRepos: {
        ...state.discoveryRepos,
        [channel]: [...(state.discoveryRepos[channel] || []), ...repos],
      },
    })),
  // Trending 快照（开发守则 §7）：去重、上限与超期清理都在 utils 的纯函数里，
  // 这里只负责把结果写回 Store。
  recordTrendingSnapshot: (snapshot) =>
    set((state) => ({
      trendingSnapshots: recordTrendingSnapshot(state.trendingSnapshots, snapshot),
    })),
});

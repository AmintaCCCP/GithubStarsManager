import type {
  DiscoveryChannelId,
  DiscoveryPlatform,
  DiscoveryRepo,
  TopicCategory,
  TrendingTimeRange,
} from '../../../types';

export type PlatformFilteredDiscoveryChannelId =
  'trending' | 'hot-release' | 'most-popular' | 'topic';

export interface DiscoveryChannelFilterContext {
  discoveryPlatform: DiscoveryPlatform;
  trendingTimeRange: TrendingTimeRange;
  discoverySelectedTopic: TopicCategory | null;
}

export const isPlatformFilteredDiscoveryChannel = (
  channelId: DiscoveryChannelId,
): channelId is PlatformFilteredDiscoveryChannelId =>
  channelId === 'trending' ||
  channelId === 'hot-release' ||
  channelId === 'most-popular' ||
  channelId === 'topic';

export const buildChannelFilterSignature = (
  channelId: PlatformFilteredDiscoveryChannelId,
  context: DiscoveryChannelFilterContext,
): string => {
  switch (channelId) {
    case 'trending':
      return JSON.stringify([channelId, context.discoveryPlatform, context.trendingTimeRange]);
    case 'topic':
      return JSON.stringify([channelId, context.discoveryPlatform, context.discoverySelectedTopic]);
    case 'hot-release':
    case 'most-popular':
      return JSON.stringify([channelId, context.discoveryPlatform]);
  }
};

export const doCachedReposMatchPlatform = (
  repos: readonly Pick<DiscoveryRepo, 'platform'>[],
  platform: DiscoveryPlatform,
): boolean => repos.every((repo) => !repo.platform || repo.platform === platform);

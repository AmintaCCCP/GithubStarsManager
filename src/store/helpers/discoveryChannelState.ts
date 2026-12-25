import type { DiscoveryChannelId, DiscoveryHydrationState, DiscoveryRepo } from '../../types';
import { defaultDiscoveryChannels } from '../schema';

export const BUILTIN_DISCOVERY_CHANNEL_IDS = defaultDiscoveryChannels.map(
  (channel) => channel.id,
) as readonly DiscoveryChannelId[];

export function createDiscoveryChannelMap<T>(
  valueOrFactory: T | ((channelId: DiscoveryChannelId) => T),
): Record<DiscoveryChannelId, T> {
  const result = {} as Record<DiscoveryChannelId, T>;
  const isFactory = typeof valueOrFactory === 'function';
  for (const channelId of BUILTIN_DISCOVERY_CHANNEL_IDS) {
    result[channelId] = isFactory
      ? (valueOrFactory as (id: DiscoveryChannelId) => T)(channelId)
      : valueOrFactory;
  }
  return result;
}

export interface DiscoveryRuntimeStateBase {
  discoveryRepos: Record<DiscoveryChannelId, DiscoveryRepo[]>;
  discoveryLastRefresh: Record<DiscoveryChannelId, string | null>;
  discoveryIsLoadingMore: Record<DiscoveryChannelId, boolean>;
  discoveryError: Record<DiscoveryChannelId, string | null>;
  discoveryLoadMoreError: Record<DiscoveryChannelId, string | null>;
  discoveryHydrationState: Record<DiscoveryChannelId, DiscoveryHydrationState | null>;
  discoveryHasMore: Record<DiscoveryChannelId, boolean>;
  discoveryNextPage: Record<DiscoveryChannelId, number>;
  discoveryTotalCount: Record<DiscoveryChannelId, number>;
}

export interface DiscoveryRuntimeStateWithLoading extends DiscoveryRuntimeStateBase {
  discoveryIsLoading: Record<DiscoveryChannelId, boolean>;
}

export function createInitialDiscoveryRuntimeState(options?: {
  includeLoading?: true;
}): DiscoveryRuntimeStateWithLoading;
export function createInitialDiscoveryRuntimeState(options: {
  includeLoading: false;
}): DiscoveryRuntimeStateBase;
export function createInitialDiscoveryRuntimeState(options?: {
  includeLoading?: boolean;
}): DiscoveryRuntimeStateBase | DiscoveryRuntimeStateWithLoading {
  const base: DiscoveryRuntimeStateBase = {
    discoveryRepos: createDiscoveryChannelMap<DiscoveryRepo[]>(() => []),
    discoveryLastRefresh: createDiscoveryChannelMap<string | null>(null),
    discoveryIsLoadingMore: createDiscoveryChannelMap<boolean>(false),
    discoveryError: createDiscoveryChannelMap<string | null>(null),
    discoveryLoadMoreError: createDiscoveryChannelMap<string | null>(null),
    discoveryHydrationState: createDiscoveryChannelMap<DiscoveryHydrationState | null>(null),
    discoveryHasMore: createDiscoveryChannelMap<boolean>(false),
    discoveryNextPage: createDiscoveryChannelMap<number>(1),
    discoveryTotalCount: createDiscoveryChannelMap<number>(0),
  };

  if (options?.includeLoading === false) {
    return base;
  }

  return {
    ...base,
    discoveryIsLoading: createDiscoveryChannelMap<boolean>(false),
  };
}

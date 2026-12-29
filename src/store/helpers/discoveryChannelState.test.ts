import { describe, expect, it } from 'vitest';
import { defaultDiscoveryChannels } from '../schema';
import {
  BUILTIN_DISCOVERY_CHANNEL_IDS,
  createDiscoveryChannelMap,
  createInitialDiscoveryRuntimeState,
} from './discoveryChannelState';

describe('discoveryChannelState helpers', () => {
  const expectedIds = defaultDiscoveryChannels.map((channel) => channel.id);

  it('derives built-in channel IDs directly from defaultDiscoveryChannels', () => {
    expect(BUILTIN_DISCOVERY_CHANNEL_IDS).toEqual(expectedIds);
    expect(BUILTIN_DISCOVERY_CHANNEL_IDS).toHaveLength(10);
  });

  it('creates channel maps with constant values and factory functions', () => {
    const flags = createDiscoveryChannelMap(false);
    expect(Object.keys(flags)).toEqual(expectedIds);
    for (const id of expectedIds) {
      expect(flags[id]).toBe(false);
    }

    const arrays = createDiscoveryChannelMap<string[]>(() => []);
    expect(Object.keys(arrays)).toEqual(expectedIds);
    arrays.trending.push('repo-1');
    expect(arrays['hot-release']).toEqual([]);
    expect(arrays.trending).not.toBe(arrays['hot-release']);
  });

  it('creates all 10 runtime discovery maps by default with independent array instances', () => {
    const state = createInitialDiscoveryRuntimeState();
    expect(Object.keys(state).sort()).toEqual([
      'discoveryError',
      'discoveryHasMore',
      'discoveryHydrationState',
      'discoveryIsLoading',
      'discoveryIsLoadingMore',
      'discoveryLastRefresh',
      'discoveryLoadMoreError',
      'discoveryNextPage',
      'discoveryRepos',
      'discoveryTotalCount',
    ]);

    for (const id of expectedIds) {
      expect(state.discoveryRepos[id]).toEqual([]);
      expect(state.discoveryLastRefresh[id]).toBeNull();
      expect(state.discoveryIsLoading[id]).toBe(false);
      expect(state.discoveryIsLoadingMore[id]).toBe(false);
      expect(state.discoveryError[id]).toBeNull();
      expect(state.discoveryLoadMoreError[id]).toBeNull();
      expect(state.discoveryHydrationState[id]).toBeNull();
      expect(state.discoveryHasMore[id]).toBe(false);
      expect(state.discoveryNextPage[id]).toBe(1);
      expect(state.discoveryTotalCount[id]).toBe(0);
    }

    expect(state.discoveryRepos.trending).not.toBe(state.discoveryRepos.weekly);
  });

  it('omits discoveryIsLoading when includeLoading is false', () => {
    const state = createInitialDiscoveryRuntimeState({ includeLoading: false });
    expect('discoveryIsLoading' in state).toBe(false);
    expect(Object.keys(state).sort()).toEqual([
      'discoveryError',
      'discoveryHasMore',
      'discoveryHydrationState',
      'discoveryIsLoadingMore',
      'discoveryLastRefresh',
      'discoveryLoadMoreError',
      'discoveryNextPage',
      'discoveryRepos',
      'discoveryTotalCount',
    ]);
  });
});

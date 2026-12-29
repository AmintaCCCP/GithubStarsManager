import { beforeEach, describe, expect, it } from 'vitest';
import {
  AHEAD_FORK_SUMMARY_CACHE_BASE_KEY,
  getCachedAheadForkSummary,
  setCachedAheadForkSummary,
} from './aheadForkSummaryCache';
import { clearProfileLocalStorage, scopedKey } from './profileStorage';
import type { AheadForkAISummary } from '../features/repositories/application/aheadForkExplorer';

const sampleSummary: AheadForkAISummary = {
  oneLiner: 'Community fork with Wayland support',
  coreFeatures: ['Wayland native rendering'],
  bugFixesAndCompatibility: ['Fixes crash on startup'],
  dependencyAndArchitecture: ['Upgrades TypeScript to 5.8'],
  generatedAt: '2026-06-01T00:00:00Z',
};

describe('aheadForkSummaryCache', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('keys summaries by forkHeadSha + baseSha + language', () => {
    setCachedAheadForkSummary('head1', 'base1', 'zh', sampleSummary, 'default');

    expect(getCachedAheadForkSummary('head1', 'base1', 'zh', 'default')).toEqual(sampleSummary);
    expect(getCachedAheadForkSummary('head1', 'base1', 'en', 'default')).toBeNull();
    expect(getCachedAheadForkSummary('head2', 'base1', 'zh', 'default')).toBeNull();
    expect(getCachedAheadForkSummary('head1', 'base2', 'zh', 'default')).toBeNull();
  });

  it('ignores malformed cached summaries instead of returning an invalid shape', () => {
    window.localStorage.setItem(
      scopedKey(AHEAD_FORK_SUMMARY_CACHE_BASE_KEY, 'default'),
      JSON.stringify({
        'head1::base1::zh': {
          summary: { oneLiner: 'partial', generatedAt: '2026-06-01T00:00:00Z' },
          updatedAt: Date.now(),
        },
      }),
    );

    expect(getCachedAheadForkSummary('head1', 'base1', 'zh', 'default')).toBeNull();
  });

  it('isolates cache across multi-account profiles via scopedKey and cleans up in clearProfileLocalStorage', () => {
    setCachedAheadForkSummary('head1', 'base1', 'zh', sampleSummary, 'default');
    setCachedAheadForkSummary(
      'head1',
      'base1',
      'zh',
      { ...sampleSummary, oneLiner: 'Profile B summary' },
      'p_account2',
    );

    expect(
      window.localStorage.getItem(scopedKey(AHEAD_FORK_SUMMARY_CACHE_BASE_KEY, 'p_account2')),
    ).toBeTruthy();
    expect(getCachedAheadForkSummary('head1', 'base1', 'zh', 'default')?.oneLiner).toBe(
      'Community fork with Wayland support',
    );
    expect(getCachedAheadForkSummary('head1', 'base1', 'zh', 'p_account2')?.oneLiner).toBe(
      'Profile B summary',
    );

    clearProfileLocalStorage('p_account2');

    expect(getCachedAheadForkSummary('head1', 'base1', 'zh', 'p_account2')).toBeNull();
    expect(getCachedAheadForkSummary('head1', 'base1', 'zh', 'default')?.oneLiner).toBe(
      'Community fork with Wayland support',
    );
  });
});

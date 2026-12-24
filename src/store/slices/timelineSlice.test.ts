import { describe, expect, it } from 'vitest';
import {
  applyMarkReleasesAsReadByIds,
  applyRestoreReleasesReadSnapshot,
  captureReleaseReadSnapshot,
} from './timelineSlice';
import type { Release } from '../../types';

const makeRelease = (id: number, overrides: Partial<Release> = {}): Release => ({
  id,
  tag_name: `v${id}.0.0`,
  name: `Release ${id}`,
  body: null,
  published_at: '2026-08-20T00:00:00.000Z',
  html_url: `https://github.com/owner/repo/releases/tag/v${id}.0.0`,
  prerelease: false,
  repository: {
    id: 1,
    full_name: 'owner/repo',
    name: 'repo',
  },
  assets: [],
  ...overrides,
});

describe('timelineSlice scoped batch mark-read helpers', () => {
  it('captures exact pre-mutation snapshot with cloned updated_asset_ids', () => {
    const r1 = makeRelease(1, { is_read: false, updated_asset_ids: [10, 11] });
    const r2 = makeRelease(2, { is_read: true, updated_asset_ids: [] });
    const state = {
      releases: [r1, r2],
      readReleases: new Set<number>([2]),
    };

    const snapshot = captureReleaseReadSnapshot(state, [1, 2]);
    expect(snapshot).toEqual([
      {
        id: 1,
        wasInReadReleases: false,
        is_read: false,
        updated_asset_ids: [10, 11],
      },
      {
        id: 2,
        wasInReadReleases: true,
        is_read: true,
        updated_asset_ids: [],
      },
    ]);

    // Mutating original release array must not affect the captured snapshot.
    r1.updated_asset_ids?.push(99);
    expect(snapshot[0].updated_asset_ids).toEqual([10, 11]);
  });

  it('marks only targeted release IDs as read while keeping other releases untouched', () => {
    const r1 = makeRelease(1, { is_read: false, updated_asset_ids: [101] });
    const r2 = makeRelease(2, { is_read: false, updated_asset_ids: [202] });
    const r3 = makeRelease(3, { is_read: true });
    const state = {
      releases: [r1, r2, r3],
      readReleases: new Set<number>([3]),
    };

    const next = applyMarkReleasesAsReadByIds(state, [1]);

    expect(next.readReleases).toEqual(new Set([1, 3]));
    expect(next.releases[0]).toEqual({
      ...r1,
      is_read: true,
      updated_asset_ids: [],
    });
    // Untouched releases preserve exact object reference.
    expect(next.releases[1]).toBe(r2);
    expect(next.releases[2]).toBe(r3);
  });

  it('restores readReleases, is_read, and updated_asset_ids from snapshot without disturbing unrelated releases', () => {
    const r1 = makeRelease(1, { is_read: false, updated_asset_ids: [101, 102] });
    const r2 = makeRelease(2, { is_read: false, updated_asset_ids: [202] });
    const r3 = makeRelease(3, { is_read: undefined });
    const initialState = {
      releases: [r1, r2, r3],
      readReleases: new Set<number>([999]),
    };

    const snapshot = captureReleaseReadSnapshot(initialState, [1, 3]);
    const marked = applyMarkReleasesAsReadByIds(initialState, [1, 3]);
    expect(marked.readReleases).toEqual(new Set([999, 1, 3]));
    expect(marked.releases[0].is_read).toBe(true);
    expect(marked.releases[0].updated_asset_ids).toEqual([]);
    expect(marked.releases[2].is_read).toBe(true);

    const restored = applyRestoreReleasesReadSnapshot(marked, snapshot);
    expect(restored.readReleases).toEqual(new Set([999]));
    expect(restored.releases[0].is_read).toBe(false);
    expect(restored.releases[0].updated_asset_ids).toEqual([101, 102]);
    expect(restored.releases[1]).toBe(r2);
    expect(restored.releases[2].is_read).toBeUndefined();
    expect(restored.releases[2].updated_asset_ids).toBeUndefined();
  });

  it('preserves asset-update badges that arrived after the batch mark-read when undo runs', () => {
    const initialRelease = makeRelease(1, { is_read: false, updated_asset_ids: [101] });
    const initialState = {
      releases: [initialRelease],
      readReleases: new Set<number>(),
    };
    const snapshot = captureReleaseReadSnapshot(initialState, [1]);
    const marked = applyMarkReleasesAsReadByIds(initialState, [1]);
    const refreshed = {
      releases: [{ ...marked.releases[0], is_read: true, updated_asset_ids: [777] }],
      readReleases: marked.readReleases,
    };

    const restored = applyRestoreReleasesReadSnapshot(refreshed, snapshot);

    expect(restored.readReleases).toEqual(new Set());
    expect(restored.releases[0].is_read).toBe(false);
    expect(restored.releases[0].updated_asset_ids).toEqual([777]);
  });
});

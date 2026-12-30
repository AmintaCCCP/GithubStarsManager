import { describe, expect, it } from 'vitest';
import type { Release } from '../types';
import {
  createPluginSnapshotTracker,
  enforcePluginSnapshotBudget,
  projectPluginRelease,
} from './pluginSnapshotTracker';

function makeRelease(id: number, overrides: Partial<Release> = {}): Release {
  return {
    id,
    tag_name: `v1.0.${id}`,
    name: `Release ${id}`,
    body: `Release notes for ${id}`,
    published_at: new Date(Date.UTC(2026, 0, 1) + id * 86_400_000).toISOString(),
    html_url: `https://github.com/org/repo/releases/tag/v1.0.${id}`,
    assets: [
      {
        id: id * 100,
        name: `app-${id}.dmg`,
        size: 1024,
        download_count: 5,
        browser_download_url: `https://github.com/org/repo/releases/download/v1.0.${id}/app-${id}.dmg`,
        content_type: 'application/octet-stream',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      },
    ],
    repository: {
      id: 1,
      full_name: 'org/repo',
      name: 'repo',
    },
    ...overrides,
  };
}

describe('pluginSnapshotTracker budgeting', () => {
  it('caps projected release body length to 32 KiB', () => {
    const projected = projectPluginRelease(makeRelease(1, { body: 'x'.repeat(100 * 1024) }));
    expect(projected.body?.length).toBe(32 * 1024);
  });

  it('keeps snapshot untouched when already within byte budget', () => {
    const releases = [projectPluginRelease(makeRelease(1)), projectPluginRelease(makeRelease(2))];
    const result = enforcePluginSnapshotBudget([], releases, 1024 * 1024);
    expect(result.trimmed).toBe(false);
    expect(result.releases).toBe(releases);
  });

  it('progressively trims older release bodies, assets, and oldest entries to stay under budget', () => {
    const releases = Array.from({ length: 12 }, (_, idx) =>
      projectPluginRelease(makeRelease(idx + 1, { body: 'b'.repeat(4096) })),
    );

    const mediumBudget = 4 * 1024;
    const mediumResult = enforcePluginSnapshotBudget([], releases, mediumBudget);
    expect(mediumResult.trimmed).toBe(true);
    expect(
      new TextEncoder().encode(
        JSON.stringify({
          repositories: mediumResult.repositories,
          releases: mediumResult.releases,
        }),
      ).byteLength,
    ).toBeLessThanOrEqual(mediumBudget);

    const tightBudget = 900;
    const tightResult = enforcePluginSnapshotBudget([], releases, tightBudget);
    expect(tightResult.trimmed).toBe(true);
    expect(
      new TextEncoder().encode(
        JSON.stringify({ repositories: tightResult.repositories, releases: tightResult.releases }),
      ).byteLength,
    ).toBeLessThanOrEqual(tightBudget);
    expect(tightResult.releases.length).toBeGreaterThan(0);
    expect(tightResult.releases.length).toBeLessThan(12);
    expect(tightResult.releases[0].id).toBe(12);
  });

  it('keeps budgeted snapshots stable across patch and full-sync plans after trimming bodies', () => {
    const releases = Array.from({ length: 12 }, (_, idx) =>
      makeRelease(idx + 1, { body: 'b'.repeat(4096) }),
    );
    const needs = { repositories: false, releases: true };
    const tracker = createPluginSnapshotTracker(8192);

    const full = tracker.buildFullSync({ repositories: [], releases, needs });
    expect(full.snapshot.releases).toHaveLength(12);
    expect(full.snapshot.releases.every((release) => release.body === null)).toBe(true);
    full.commit();

    expect(tracker.planSync({ repositories: [], releases, needs, allowPatch: true }).kind).toBe(
      'noop',
    );
    expect(tracker.planSync({ repositories: [], releases, needs, allowPatch: false }).kind).toBe(
      'noop',
    );

    const nextReleases = [...releases, makeRelease(13, { body: 'fresh notes' })];
    const patch = tracker.planSync({
      repositories: [],
      releases: nextReleases,
      needs,
      allowPatch: true,
    });
    expect(patch.kind).toBe('patch');
    if (patch.kind === 'patch') {
      expect(patch.patch.upsertReleases?.map((release) => release.id)).toEqual([13]);
      expect(patch.patch.upsertReleases?.[0].body).toBeNull();
      expect(patch.patch.removeReleaseIds).toBeUndefined();
      patch.commit();
    }

    expect(
      tracker.planSync({
        repositories: [],
        releases: nextReleases,
        needs,
        allowPatch: true,
      }).kind,
    ).toBe('noop');
  });

  it('keeps budgeted snapshots stable when oldest releases were dropped', () => {
    const releases = Array.from({ length: 12 }, (_, idx) =>
      makeRelease(idx + 1, { body: 'b'.repeat(4096) }),
    );
    const needs = { repositories: false, releases: true };
    const tracker = createPluginSnapshotTracker(900);

    const full = tracker.buildFullSync({ repositories: [], releases, needs });
    expect(full.snapshot.releases.length).toBeGreaterThan(0);
    expect(full.snapshot.releases.length).toBeLessThan(12);
    full.commit();

    expect(tracker.planSync({ repositories: [], releases, needs, allowPatch: true }).kind).toBe(
      'noop',
    );
    expect(tracker.planSync({ repositories: [], releases, needs, allowPatch: false }).kind).toBe(
      'noop',
    );
  });
});

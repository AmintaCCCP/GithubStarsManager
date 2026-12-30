import { describe, expect, it, vi } from 'vitest';
import type { Release } from '../../../types';
import {
  buildLocalPeriodicDigestMarkdown,
  buildPeriodicDigestEntries,
  isPeriodicDigestDue,
  loadLatestPeriodicDigest,
  loadPeriodicDigestConfig,
  saveLatestPeriodicDigest,
  savePeriodicDigestConfig,
  sanitizePeriodicDigestConfig,
} from './periodicReleaseDigest';

const makeRelease = (overrides: Partial<Release> = {}): Release => ({
  id: 1,
  tag_name: 'v1.0.0',
  name: 'v1.0.0',
  body: 'Regular bug fixes',
  published_at: '2026-06-10T08:00:00.000Z',
  html_url: 'https://github.com/acme/demo/releases/tag/v1.0.0',
  assets: [],
  repository: {
    id: 10,
    full_name: 'acme/demo',
    name: 'demo',
  },
  ...overrides,
});

describe('periodicReleaseDigest', () => {
  it('sanitizes invalid periodic digest config values safely', () => {
    const sanitized = sanitizePeriodicDigestConfig({
      enabled: true,
      cadence: 'monthly',
      time: 'invalid',
      weekday: -2,
      includeUnreadOnly: false,
      deliverToWebhooks: true,
      deliverDesktopNotification: false,
    });

    expect(sanitized.enabled).toBe(true);
    expect(sanitized.cadence).toBe('daily');
    expect(sanitized.time).toBe('09:00');
    expect(sanitized.weekday).toBe(1);
    expect(sanitized.includeUnreadOnly).toBe(false);
    expect(sanitized.deliverToWebhooks).toBe(true);
    expect(sanitized.deliverDesktopNotification).toBe(false);
  });

  it('filters releases by daily/weekly window and includeUnreadOnly, and flags risk signals', () => {
    const now = new Date('2026-06-10T12:00:00.000Z');
    const releases: Release[] = [
      makeRelease({
        id: 1,
        tag_name: 'v2.0.0',
        body: 'Fixes CVE-2026-12345\nBREAKING CHANGE: drop Node 18',
        published_at: '2026-06-10T06:00:00.000Z',
      }),
      makeRelease({
        id: 2,
        tag_name: 'v1.9.0',
        body: 'Minor docs update',
        published_at: '2026-06-08T06:00:00.000Z',
      }),
      makeRelease({
        id: 3,
        tag_name: 'v1.8.0',
        body: 'Old release outside 7d window',
        published_at: '2026-05-20T06:00:00.000Z',
      }),
    ];

    const daily = buildPeriodicDigestEntries(releases, {
      cadence: 'daily',
      includeUnreadOnly: false,
      readReleaseIds: new Set<number>(),
      now,
    });
    expect(daily.entries.map((item) => item.releaseId)).toEqual([1]);
    expect(daily.entries[0].hasSecurityFix).toBe(true);
    expect(daily.entries[0].hasBreakingChange).toBe(true);
    expect(daily.entries[0].securityIdentifiers).toEqual(['CVE-2026-12345']);
    expect(daily.stats.securityFixCount).toBe(1);
    expect(daily.stats.breakingChangeCount).toBe(1);

    const weeklyUnread = buildPeriodicDigestEntries(releases, {
      cadence: 'weekly',
      includeUnreadOnly: true,
      readReleaseIds: new Set<number>([1]),
      now,
    });
    expect(weeklyUnread.entries.map((item) => item.releaseId)).toEqual([2]);
  });

  it('builds structured local fallback markdown with security and breaking sections', () => {
    const now = new Date('2026-06-10T12:00:00.000Z');
    const { entries } = buildPeriodicDigestEntries(
      [
        makeRelease({
          id: 1,
          tag_name: 'v2.0.0',
          body: 'Patched CVE-2026-99999\nBREAKING CHANGE: removed legacy API',
          published_at: '2026-06-10T09:00:00.000Z',
        }),
        makeRelease({
          id: 2,
          tag_name: 'v1.1.0',
          body: 'Improved performance',
          published_at: '2026-06-10T10:00:00.000Z',
          repository: { id: 11, full_name: 'acme/other', name: 'other' },
        }),
      ],
      { cadence: 'daily', includeUnreadOnly: false, now },
    );

    const markdown = buildLocalPeriodicDigestMarkdown(entries, {
      securityHeading: '安全修复',
      breakingHeading: '破坏性变更',
      generalHeading: '常规更新',
      emptyBody: '暂无更新',
    });
    expect(markdown).toContain('CVE-2026-99999');
    expect(markdown).toContain('acme/demo');
    expect(markdown).toContain('acme/other');
    expect(markdown).toContain('## 安全修复');
    expect(markdown).toContain('## 破坏性变更');
    expect(markdown).toContain('## 常规更新');
  });

  it('evaluates isPeriodicDigestDue for daily and weekly schedules without duplicate runs', () => {
    const dailyCfg = sanitizePeriodicDigestConfig({
      enabled: true,
      cadence: 'daily',
      time: '09:00',
    });

    const beforeHour = new Date(2026, 5, 10, 8, 30, 0);
    const atHour = new Date(2026, 5, 10, 9, 15, 0);
    expect(isPeriodicDigestDue(dailyCfg, beforeHour)).toBe(false);
    expect(isPeriodicDigestDue(dailyCfg, atHour)).toBe(true);

    const alreadyRanToday = {
      ...dailyCfg,
      lastGeneratedAt: new Date(2026, 5, 10, 9, 0, 5).toISOString(),
    };
    expect(isPeriodicDigestDue(alreadyRanToday, atHour)).toBe(false);

    const weeklyCfg = sanitizePeriodicDigestConfig({
      enabled: true,
      cadence: 'weekly',
      weekday: 1, // Monday
      time: '10:00',
    });
    const mondayMorning = new Date(2026, 5, 8, 10, 5, 0); // 2026-06-08 is Monday
    const tuesdayMorning = new Date(2026, 5, 9, 10, 5, 0);
    expect(isPeriodicDigestDue(weeklyCfg, mondayMorning)).toBe(true);
    expect(isPeriodicDigestDue(weeklyCfg, tuesdayMorning)).toBe(false);
  });

  it('drops malformed cached digests instead of rendering corrupt data', () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
    });
    try {
      savePeriodicDigestConfig('acct-1', {
        enabled: true,
        cadence: 'weekly',
        time: '10:00',
        weekday: 1,
        includeUnreadOnly: true,
        deliverToWebhooks: false,
        deliverDesktopNotification: false,
      });
      const config = loadPeriodicDigestConfig('acct-1');
      expect(config.cadence).toBe('weekly');
      expect(config.includeUnreadOnly).toBe(true);

      storage.set('gsm:release-periodic-digest-latest:v1:acct-1', JSON.stringify({ markdown: 42 }));
      expect(loadLatestPeriodicDigest('acct-1')).toBeNull();

      storage.set(
        'gsm:release-periodic-digest-latest:v1:acct-1',
        JSON.stringify({
          id: 'digest_1',
          cadence: 'daily',
          generatedAt: '2026-06-10T10:00:00.000Z',
          periodStart: '2026-06-09T10:00:00.000Z',
          periodEnd: '2026-06-10T10:00:00.000Z',
          source: 'local_fallback',
          markdown: 'ok',
          stats: {
            totalReleases: 0,
            repoCount: 0,
            securityFixCount: 0,
            breakingChangeCount: 0,
          },
          entries: [],
        }),
      );
      expect(loadLatestPeriodicDigest('acct-1')?.id).toBe('digest_1');

      saveLatestPeriodicDigest('acct-1', {
        id: 'digest_2',
        cadence: 'daily',
        generatedAt: '2026-06-10T11:00:00.000Z',
        periodStart: '2026-06-09T11:00:00.000Z',
        periodEnd: '2026-06-10T11:00:00.000Z',
        source: 'local_fallback',
        markdown: 'next',
        stats: {
          totalReleases: 0,
          repoCount: 0,
          securityFixCount: 0,
          breakingChangeCount: 0,
        },
        entries: [],
      });
      expect(loadLatestPeriodicDigest('acct-1')?.id).toBe('digest_2');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

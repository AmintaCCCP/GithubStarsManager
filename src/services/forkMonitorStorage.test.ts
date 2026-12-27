import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_FORK_MONITOR_CONFIG,
  isWithinQuietHours,
  loadForkMonitorSnapshot,
  saveForkMonitorConfig,
  saveForkMonitorSummary,
} from './forkMonitorStorage';

describe('forkMonitorStorage', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('returns default config and null summary when empty', () => {
    const snap = loadForkMonitorSnapshot('alice');
    expect(snap.config).toEqual(DEFAULT_FORK_MONITOR_CONFIG);
    expect(snap.lastSummary).toBeNull();
  });

  it('persists and sanitizes config and summary per account', () => {
    saveForkMonitorConfig('alice', {
      enabled: true,
      intervalMinutes: 180,
      desktopNotificationEnabled: false,
      aggregateSummary: true,
      quietHours: { enabled: true, start: '22:30', end: '07:30' },
    });
    saveForkMonitorSummary('alice', {
      checkedAt: '2026-08-20T10:00:00.000Z',
      checkedCount: 5,
      behindCount: 2,
      divergedCount: 1,
      failedCount: 0,
      newlyDetectedRepos: ['alice/repo-1'],
    });

    const aliceSnap = loadForkMonitorSnapshot('alice');
    expect(aliceSnap.config.enabled).toBe(true);
    expect(aliceSnap.config.intervalMinutes).toBe(180);
    expect(aliceSnap.config.quietHours.start).toBe('22:30');
    expect(aliceSnap.lastSummary?.checkedCount).toBe(5);
    expect(aliceSnap.lastSummary?.newlyDetectedRepos).toEqual(['alice/repo-1']);

    // Isolated per account
    const bobSnap = loadForkMonitorSnapshot('bob');
    expect(bobSnap.config.enabled).toBe(false);
    expect(bobSnap.lastSummary).toBeNull();
  });

  it('evaluates same-day and overnight quiet hours correctly', () => {
    const overnight = { enabled: true, start: '23:00', end: '08:00' };
    expect(isWithinQuietHours(overnight, new Date(2026, 7, 20, 23, 30))).toBe(true);
    expect(isWithinQuietHours(overnight, new Date(2026, 7, 20, 3, 15))).toBe(true);
    expect(isWithinQuietHours(overnight, new Date(2026, 7, 20, 12, 0))).toBe(false);

    const sameDay = { enabled: true, start: '13:00', end: '15:00' };
    expect(isWithinQuietHours(sameDay, new Date(2026, 7, 20, 14, 0))).toBe(true);
    expect(isWithinQuietHours(sameDay, new Date(2026, 7, 20, 16, 0))).toBe(false);

    expect(isWithinQuietHours({ enabled: false, start: '00:00', end: '23:59' })).toBe(false);
  });
});

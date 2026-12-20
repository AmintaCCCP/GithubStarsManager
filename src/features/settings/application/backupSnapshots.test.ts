import { describe, expect, it } from 'vitest';
import {
  buildBackupSnapshots,
  formatBackupFilename,
  isBackupFilename,
} from './backupSnapshots';

describe('backupSnapshots', () => {
  it('formats ASCII-safe UTC ISO timestamped filenames without colons', () => {
    const first = formatBackupFilename(new Date('2026-12-20T01:30:00.123Z'));
    const second = formatBackupFilename(new Date('2026-12-20T01:30:45.999Z'));

    expect(first).toBe('github-stars-backup-2026-12-20T01-30-00Z.json');
    expect(second).toBe('github-stars-backup-2026-12-20T01-30-45Z.json');
    expect(first).not.toBe(second);
    expect(first).not.toContain(':');
  });

  it('filters to backup json files and sorts ISO and legacy snapshots newest first', () => {
    const snapshots = buildBackupSnapshots([
      {
        filename: 'notes.json',
        lastModified: '2026-12-21T00:00:00.000Z',
        size: 120,
      },
      {
        filename: 'github-stars-backup-2026-12-18.json',
        lastModified: null,
        size: 409 * 1024,
      },
      {
        filename: 'github-stars-backup-2026-12-20T08-15-04Z.json',
        lastModified: '2026-12-20T08:15:10.000Z',
        size: 421 * 1024,
      },
      {
        filename: 'github-stars-backup-2026-12-20T09-42-10Z.json',
        lastModified: null,
        size: null,
      },
      {
        filename: 'github-stars-backup-2026-12-19T18-30-22Z.json',
        lastModified: '2026-12-19T18:30:22.000Z',
        size: 415 * 1024,
      },
    ]);

    expect(snapshots.map((item) => item.filename)).toEqual([
      'github-stars-backup-2026-12-20T09-42-10Z.json',
      'github-stars-backup-2026-12-20T08-15-04Z.json',
      'github-stars-backup-2026-12-19T18-30-22Z.json',
      'github-stars-backup-2026-12-18.json',
    ]);
    expect(snapshots[0]).toEqual({
      filename: 'github-stars-backup-2026-12-20T09-42-10Z.json',
      timestampMs: Date.parse('2026-12-20T09:42:10Z'),
      isDateOnly: false,
      size: null,
    });
    expect(snapshots[3]).toEqual({
      filename: 'github-stars-backup-2026-12-18.json',
      timestampMs: Date.UTC(2026, 11, 18),
      isDateOnly: true,
      size: 409 * 1024,
    });
  });

  it('uses getlastmodified for legacy date-only backups when available', () => {
    const snapshots = buildBackupSnapshots([
      {
        filename: 'github-stars-backup-2026-12-18.json',
        lastModified: '2026-12-18T14:20:00.000Z',
        size: 1024,
      },
    ]);

    expect(snapshots[0].timestampMs).toBe(Date.parse('2026-12-18T14:20:00.000Z'));
    expect(snapshots[0].isDateOnly).toBe(false);
  });

  it('keeps unknown timestamp backup files at the end without throwing', () => {
    expect(isBackupFilename('github-stars-backup-custom.json')).toBe(true);
    const snapshots = buildBackupSnapshots([
      { filename: 'github-stars-backup-custom.json', lastModified: null, size: -5 },
      { filename: 'github-stars-backup-2026-12-18.json', lastModified: null, size: 512 },
    ]);

    expect(snapshots.map((item) => item.filename)).toEqual([
      'github-stars-backup-2026-12-18.json',
      'github-stars-backup-custom.json',
    ]);
    expect(snapshots[1].timestampMs).toBeNull();
    expect(snapshots[1].size).toBeNull();
  });
});

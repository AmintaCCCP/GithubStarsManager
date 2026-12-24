import { describe, expect, it } from 'vitest';
import { buildBackupSnapshots, formatBackupFilename, isBackupFilename } from './backupSnapshots';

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

  it('rejects unsafe, traversal, encoded, query/fragment, and control-char filenames', () => {
    const unsafe = [
      'github-stars-backup-..%2F..%2Fsecret.json',
      'github-stars-backup-../../secret.json',
      'github-stars-backup-sub/file.json',
      'github-stars-backup-sub\\file.json',
      'github-stars-backup-a..b.json',
      'github-stars-backup-foo?bar=1.json',
      'github-stars-backup-foo#frag.json',
      'github-stars-backup-%E0%A4%A.json',
      'github-stars-backup-null\u0000.json',
      'github-stars-backup-ctrl\n.json',
      '   ',
      '.',
      '..',
    ];
    for (const filename of unsafe) {
      expect(isBackupFilename(filename), `expected unsafe: ${JSON.stringify(filename)}`).toBe(
        false,
      );
    }

    const snapshots = buildBackupSnapshots([
      ...unsafe.map((filename) => ({ filename, lastModified: null, size: 10 })),
      { filename: 'github-stars-backup-2026-12-20T09-42-10Z.json', lastModified: null, size: 20 },
    ]);
    expect(snapshots.map((item) => item.filename)).toEqual([
      'github-stars-backup-2026-12-20T09-42-10Z.json',
    ]);
  });

  it('rejects rolled-over calendar dates and invalid times in ISO timestamp filenames', () => {
    const snapshots = buildBackupSnapshots([
      { filename: 'github-stars-backup-2026-02-31T12-00-00Z.json', lastModified: null, size: 100 },
      { filename: 'github-stars-backup-2026-04-31T12-00-00Z.json', lastModified: null, size: 100 },
      { filename: 'github-stars-backup-2026-12-20T24-00-00Z.json', lastModified: null, size: 100 },
      {
        filename: 'github-stars-backup-2026-02-30T12-00-00Z.json',
        lastModified: '2026-03-01T00:00:00.000Z',
        size: 100,
      },
    ]);

    const byName = new Map(snapshots.map((s) => [s.filename, s]));
    expect(byName.get('github-stars-backup-2026-02-31T12-00-00Z.json')?.timestampMs).toBeNull();
    expect(byName.get('github-stars-backup-2026-04-31T12-00-00Z.json')?.timestampMs).toBeNull();
    expect(byName.get('github-stars-backup-2026-12-20T24-00-00Z.json')?.timestampMs).toBeNull();
    expect(byName.get('github-stars-backup-2026-02-30T12-00-00Z.json')?.timestampMs).toBe(
      Date.parse('2026-03-01T00:00:00.000Z'),
    );
  });

  it('deduplicates duplicate filenames and prefers entries with non-null timestampMs and size', () => {
    const snapshots = buildBackupSnapshots([
      { filename: 'github-stars-backup-2026-12-18.json', lastModified: null, size: null },
      {
        filename: 'github-stars-backup-2026-12-18.json',
        lastModified: '2026-12-18T14:20:00.000Z',
        size: 1024,
      },
      { filename: 'github-stars-backup-custom.json', lastModified: null, size: 512 },
      {
        filename: 'github-stars-backup-custom.json',
        lastModified: '2026-12-19T00:00:00.000Z',
        size: null,
      },
    ]);

    expect(snapshots).toHaveLength(2);
    expect(snapshots[0]).toEqual({
      filename: 'github-stars-backup-custom.json',
      timestampMs: Date.parse('2026-12-19T00:00:00.000Z'),
      isDateOnly: false,
      size: 512,
    });
    expect(snapshots[1]).toEqual({
      filename: 'github-stars-backup-2026-12-18.json',
      timestampMs: Date.parse('2026-12-18T14:20:00.000Z'),
      isDateOnly: false,
      size: 1024,
    });
  });
});

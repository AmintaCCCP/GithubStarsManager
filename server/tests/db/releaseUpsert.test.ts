import { afterEach, describe, expect, it } from 'vitest';
import type DatabaseType from 'better-sqlite3';
import { buildReleaseUpsertSql, upsertReleases } from '../../src/db/releaseUpsert.js';
import { initializeSchema } from '../../src/db/schema.js';

async function loadSqlite(): Promise<typeof DatabaseType | null> {
  try {
    const mod = await import('better-sqlite3');
    const db = new mod.default(':memory:');
    db.close();
    return mod.default;
  } catch {
    return null;
  }
}

const BetterSqlite3 = await loadSqlite();
const describeIfDb = BetterSqlite3 ? describe : describe.skip;

function createMockDb() {
  const preparedSql: string[] = [];
  const executions: Array<{ sql: string; params: unknown[] }> = [];

  const db = {
    prepare: (sql: string) => {
      preparedSql.push(sql);
      return {
        run: (...params: unknown[]) => {
          executions.push({ sql, params });
          return { changes: 1 };
        },
      };
    },
  };

  return {
    db: db as unknown as DatabaseType.Database,
    preparedSql,
    executions,
  };
}

describe('buildReleaseUpsertSql', () => {
  it('builds preserve-is_read SQL without CASE WHEN or is_read in WHERE', () => {
    const sql = buildReleaseUpsertSql('releases.is_read');
    expect(sql).toContain('INSERT INTO releases');
    expect(sql).toContain('is_read = releases.is_read');
    expect(sql).not.toContain('is_read = excluded.is_read');
    expect(sql).not.toContain('is_read = CASE WHEN');
    expect(sql).not.toContain('releases.is_read IS NOT excluded.is_read');
  });

  it('builds overwrite-is_read SQL without CASE WHEN and checks is_read in WHERE', () => {
    const sql = buildReleaseUpsertSql('excluded.is_read');
    expect(sql).toContain('INSERT INTO releases');
    expect(sql).toContain('is_read = excluded.is_read');
    expect(sql).not.toContain('is_read = releases.is_read');
    expect(sql).not.toContain('is_read = CASE WHEN');
    expect(sql).toContain('releases.is_read IS NOT excluded.is_read');
  });
});

describe('upsertReleases (unit)', () => {
  it('returns 0 without preparing statements for an empty batch', () => {
    const { db, preparedSql, executions } = createMockDb();
    const count = upsertReleases(db, [], {
      allowStringifiedAssets: false,
      repoFieldPrecedence: 'nestedFirst',
    });

    expect(count).toBe(0);
    expect(preparedSql).toHaveLength(0);
    expect(executions).toHaveLength(0);
  });

  it('prepares both statements once per batch and routes records by explicit boolean is_read', () => {
    const { db, preparedSql, executions } = createMockDb();
    const count = upsertReleases(
      db,
      [
        {
          id: 1,
          tag_name: 'v1.0.0',
          repo_id: 10,
          repo_full_name: 'owner/repo',
          repo_name: 'repo',
        },
        {
          id: 2,
          tag_name: 'v2.0.0',
          is_read: true,
          repo_id: 10,
          repo_full_name: 'owner/repo',
          repo_name: 'repo',
        },
        {
          id: 3,
          tag_name: 'v3.0.0',
          is_read: false,
          repo_id: 10,
          repo_full_name: 'owner/repo',
          repo_name: 'repo',
        },
      ],
      {
        allowStringifiedAssets: false,
        repoFieldPrecedence: 'nestedFirst',
      },
    );

    expect(count).toBe(3);
    // 2 release UPSERT statements + 1 sync_revisions bump statement
    expect(preparedSql).toHaveLength(3);
    expect(executions).toHaveLength(4);

    expect(executions[0].sql).toContain('is_read = releases.is_read');
    expect(executions[0].params[8]).toBe(0);

    expect(executions[1].sql).toContain('is_read = excluded.is_read');
    expect(executions[1].params[8]).toBe(1);

    expect(executions[2].sql).toContain('is_read = excluded.is_read');
    expect(executions[2].params[8]).toBe(0);

    expect(executions[3].sql).toContain('INSERT INTO sync_revisions');
    expect(executions[3].params).toEqual(['releases']);
  });

  it('persists zipball_url and tarball_url on both preserve and overwrite paths', () => {
    const { db, executions } = createMockDb();
    upsertReleases(
      db,
      [
        {
          id: 10,
          tag_name: 'v1.0',
          repo_id: 1,
          repo_full_name: 'owner/repo',
          repo_name: 'repo',
          zipball_url: 'https://example.com/zip',
          tarball_url: 'https://example.com/tar',
        },
        {
          id: 11,
          tag_name: 'v2.0',
          is_read: false,
          repo_id: 1,
          repo_full_name: 'owner/repo',
          repo_name: 'repo',
          zipball_url: 'https://example.com/z2',
          tarball_url: 'https://example.com/t2',
        },
      ],
      {
        allowStringifiedAssets: true,
        repoFieldPrecedence: 'flatFirst',
      },
    );

    expect(executions[0].sql).toContain('is_read = releases.is_read');
    expect(executions[0].sql).toContain('zipball_url = excluded.zipball_url');
    expect(executions[0].sql).toContain('tarball_url = excluded.tarball_url');
    expect(executions[0].params[13]).toBe('https://example.com/zip');
    expect(executions[0].params[14]).toBe('https://example.com/tar');

    expect(executions[1].sql).toContain('is_read = excluded.is_read');
    expect(executions[1].sql).toContain('zipball_url = excluded.zipball_url');
    expect(executions[1].sql).toContain('tarball_url = excluded.tarball_url');
    expect(executions[1].params[8]).toBe(0);
    expect(executions[1].params[13]).toBe('https://example.com/z2');
    expect(executions[1].params[14]).toBe('https://example.com/t2');
  });

  it('handles allowStringifiedAssets option', () => {
    const stringified = '[{"id":1,"name":"a.dmg"}]';
    const arrayAssets = [{ id: 2, name: 'b.dmg' }];

    const mockDisallow = createMockDb();
    upsertReleases(
      mockDisallow.db,
      [
        { id: 1, tag_name: 'v1', assets: stringified },
        { id: 2, tag_name: 'v2', assets: arrayAssets },
        { id: 3, tag_name: 'v3' },
      ],
      {
        allowStringifiedAssets: false,
        repoFieldPrecedence: 'nestedFirst',
      },
    );
    expect(mockDisallow.executions[0].params[9]).toBe(JSON.stringify(stringified));
    expect(mockDisallow.executions[1].params[9]).toBe(JSON.stringify(arrayAssets));
    expect(mockDisallow.executions[2].params[9]).toBe('[]');

    const mockAllow = createMockDb();
    upsertReleases(
      mockAllow.db,
      [
        { id: 1, tag_name: 'v1', assets: stringified },
        { id: 2, tag_name: 'v2', assets: arrayAssets },
        { id: 3, tag_name: 'v3' },
      ],
      {
        allowStringifiedAssets: true,
        repoFieldPrecedence: 'flatFirst',
      },
    );
    expect(mockAllow.executions[0].params[9]).toBe(stringified);
    expect(mockAllow.executions[1].params[9]).toBe(JSON.stringify(arrayAssets));
    expect(mockAllow.executions[2].params[9]).toBe('[]');
  });

  it('respects repoFieldPrecedence option (nestedFirst vs flatFirst)', () => {
    const releaseWithBoth = {
      id: 1,
      tag_name: 'v1',
      repo_id: 100,
      repo_full_name: 'flat/repo',
      repo_name: 'flat-repo',
      repository: {
        id: 200,
        full_name: 'nested/repo',
        name: 'nested-repo',
      },
    };
    const releaseWithFlatOnly = {
      id: 2,
      tag_name: 'v2',
      repo_id: 101,
      repo_full_name: 'flat/only',
      repo_name: 'only',
    };
    const releaseWithNestedOnly = {
      id: 3,
      tag_name: 'v3',
      repository: {
        id: 202,
        full_name: 'nested/only',
        name: 'only-nested',
      },
    };

    const nestedMock = createMockDb();
    upsertReleases(nestedMock.db, [releaseWithBoth, releaseWithFlatOnly, releaseWithNestedOnly], {
      allowStringifiedAssets: false,
      repoFieldPrecedence: 'nestedFirst',
    });
    expect(nestedMock.executions[0].params.slice(10, 13)).toEqual([
      200,
      'nested/repo',
      'nested-repo',
    ]);
    expect(nestedMock.executions[1].params.slice(10, 13)).toEqual([101, 'flat/only', 'only']);
    expect(nestedMock.executions[2].params.slice(10, 13)).toEqual([
      202,
      'nested/only',
      'only-nested',
    ]);

    const flatMock = createMockDb();
    upsertReleases(flatMock.db, [releaseWithBoth, releaseWithFlatOnly, releaseWithNestedOnly], {
      allowStringifiedAssets: true,
      repoFieldPrecedence: 'flatFirst',
    });
    expect(flatMock.executions[0].params.slice(10, 13)).toEqual([100, 'flat/repo', 'flat-repo']);
    expect(flatMock.executions[1].params.slice(10, 13)).toEqual([101, 'flat/only', 'only']);
    expect(flatMock.executions[2].params.slice(10, 13)).toEqual([
      202,
      'nested/only',
      'only-nested',
    ]);
  });
});

describeIfDb('upsertReleases (SQLite integration)', () => {
  const openDbs: DatabaseType.Database[] = [];

  afterEach(() => {
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  function createTestDb(): DatabaseType.Database {
    const db = new BetterSqlite3!(':memory:');
    openDbs.push(db);
    initializeSchema(db);
    return db;
  }

  it('preserves existing is_read when omitted, overwrites when explicit, and skips no-op updates', () => {
    const db = createTestDb();
    const baseRelease = {
      id: 42,
      tag_name: 'v1.0.0',
      name: 'Initial',
      body: 'Notes',
      html_url: 'https://github.com/owner/repo/releases/tag/v1.0.0',
      published_at: '2026-01-01T00:00:00.000Z',
      prerelease: false,
      draft: false,
      assets: [{ id: 1, name: 'a.zip' }],
      repository: { id: 7, full_name: 'owner/repo', name: 'repo' },
      zipball_url: 'https://example.com/zip',
      tarball_url: 'https://example.com/tar',
    };

    // Initial insert without is_read defaults to 0
    upsertReleases(db, [baseRelease], {
      allowStringifiedAssets: false,
      repoFieldPrecedence: 'nestedFirst',
    });
    const row1 = db.prepare('SELECT name, is_read FROM releases WHERE id = 42').get() as {
      name: string;
      is_read: number;
    };
    expect(row1).toEqual({ name: 'Initial', is_read: 0 });

    // Mark as read explicitly
    upsertReleases(db, [{ ...baseRelease, is_read: true }], {
      allowStringifiedAssets: false,
      repoFieldPrecedence: 'nestedFirst',
    });
    const row2 = db.prepare('SELECT name, is_read FROM releases WHERE id = 42').get() as {
      name: string;
      is_read: number;
    };
    expect(row2).toEqual({ name: 'Initial', is_read: 1 });

    // Update metadata without is_read -> preserves is_read = 1
    upsertReleases(db, [{ ...baseRelease, name: 'Updated' }], {
      allowStringifiedAssets: false,
      repoFieldPrecedence: 'nestedFirst',
    });
    const row3 = db.prepare('SELECT name, is_read FROM releases WHERE id = 42').get() as {
      name: string;
      is_read: number;
    };
    expect(row3).toEqual({ name: 'Updated', is_read: 1 });

    const revBeforeNoOp = (
      db.prepare("SELECT revision FROM sync_revisions WHERE slice = 'releases'").get() as {
        revision: number;
      }
    ).revision;

    // Re-upserting identical metadata without is_read should be a no-op (no revision bump)
    upsertReleases(db, [{ ...baseRelease, name: 'Updated' }], {
      allowStringifiedAssets: false,
      repoFieldPrecedence: 'nestedFirst',
    });
    const revAfterNoOp = (
      db.prepare("SELECT revision FROM sync_revisions WHERE slice = 'releases'").get() as {
        revision: number;
      }
    ).revision;
    expect(revAfterNoOp).toBe(revBeforeNoOp);

    // Explicitly resetting is_read to false overwrites it and bumps revision
    upsertReleases(db, [{ ...baseRelease, name: 'Updated', is_read: false }], {
      allowStringifiedAssets: false,
      repoFieldPrecedence: 'nestedFirst',
    });
    const row4 = db.prepare('SELECT name, is_read FROM releases WHERE id = 42').get() as {
      name: string;
      is_read: number;
    };
    expect(row4).toEqual({ name: 'Updated', is_read: 0 });
    const revAfterOverwrite = (
      db.prepare("SELECT revision FROM sync_revisions WHERE slice = 'releases'").get() as {
        revision: number;
      }
    ).revision;
    expect(revAfterOverwrite).toBeGreaterThan(revAfterNoOp);
  });
});

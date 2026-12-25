import type Database from 'better-sqlite3';
import { bumpSyncRevisions } from '../services/syncRevisions.js';

export type ReleaseIsReadConflictBehavior = 'releases.is_read' | 'excluded.is_read';

export type RepoFieldPrecedence = 'nestedFirst' | 'flatFirst';

export interface UpsertReleasesOptions {
  allowStringifiedAssets: boolean;
  repoFieldPrecedence: RepoFieldPrecedence;
}

export function buildReleaseUpsertSql(isReadConflictValue: ReleaseIsReadConflictBehavior): string {
  const whereClauses = [
    'releases.tag_name IS NOT excluded.tag_name',
    'releases.name IS NOT excluded.name',
    'releases.body IS NOT excluded.body',
    'releases.html_url IS NOT excluded.html_url',
    'releases.published_at IS NOT excluded.published_at',
    'releases.prerelease IS NOT excluded.prerelease',
    'releases.draft IS NOT excluded.draft',
    ...(isReadConflictValue === 'excluded.is_read'
      ? ['releases.is_read IS NOT excluded.is_read']
      : []),
    'releases.assets IS NOT excluded.assets',
    'releases.repo_id IS NOT excluded.repo_id',
    'releases.repo_full_name IS NOT excluded.repo_full_name',
    'releases.repo_name IS NOT excluded.repo_name',
    'releases.zipball_url IS NOT excluded.zipball_url',
    'releases.tarball_url IS NOT excluded.tarball_url',
  ];

  return `
    INSERT INTO releases (
      id, tag_name, name, body, html_url, published_at,
      prerelease, draft, is_read, assets,
      repo_id, repo_full_name, repo_name,
      zipball_url, tarball_url
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      tag_name = excluded.tag_name,
      name = excluded.name,
      body = excluded.body,
      html_url = excluded.html_url,
      published_at = excluded.published_at,
      prerelease = excluded.prerelease,
      draft = excluded.draft,
      is_read = ${isReadConflictValue},
      assets = excluded.assets,
      repo_id = excluded.repo_id,
      repo_full_name = excluded.repo_full_name,
      repo_name = excluded.repo_name,
      zipball_url = excluded.zipball_url,
      tarball_url = excluded.tarball_url
    WHERE
      ${whereClauses.join(' OR\n      ')}
  `;
}

export function upsertReleases(
  db: Database.Database,
  releases: ReadonlyArray<Record<string, unknown>>,
  options: UpsertReleasesOptions,
): number {
  if (releases.length === 0) {
    return 0;
  }

  const stmtPreserveIsRead = db.prepare(buildReleaseUpsertSql('releases.is_read'));
  const stmtOverwriteIsRead = db.prepare(buildReleaseUpsertSql('excluded.is_read'));

  let count = 0;
  let totalChanges = 0;
  for (const release of releases) {
    const repository = release.repository as
      { id?: number; full_name?: string; name?: string } | undefined;
    // 合并 UPSERT：仅更新数据列，保留库中已有的 is_read 已读状态，避免整行替换把已读清空。
    // 仅当请求显式携带 is_read 布尔值（如导入/同步完整快照）时才覆盖已读状态。
    const hasExplicitIsRead = typeof release.is_read === 'boolean';
    const stmt = hasExplicitIsRead ? stmtOverwriteIsRead : stmtPreserveIsRead;

    const assetsValue =
      options.allowStringifiedAssets && typeof release.assets === 'string'
        ? release.assets
        : JSON.stringify(release.assets ?? []);

    const repoId =
      options.repoFieldPrecedence === 'nestedFirst'
        ? (repository?.id ?? release.repo_id ?? null)
        : (release.repo_id ?? repository?.id ?? null);
    const repoFullName =
      options.repoFieldPrecedence === 'nestedFirst'
        ? (repository?.full_name ?? release.repo_full_name ?? null)
        : (release.repo_full_name ?? repository?.full_name ?? null);
    const repoName =
      options.repoFieldPrecedence === 'nestedFirst'
        ? (repository?.name ?? release.repo_name ?? null)
        : (release.repo_name ?? repository?.name ?? null);

    const result = stmt.run(
      release.id,
      release.tag_name ?? null,
      release.name ?? null,
      release.body ?? null,
      release.html_url ?? null,
      release.published_at ?? null,
      release.prerelease ? 1 : 0,
      release.draft ? 1 : 0,
      // 保留分支下仍落 0（非空），与 releases 表 is_read DEFAULT 0 语义一致，
      // 避免新导入行写入 NULL 导致 unread 过滤（is_read = 0）漏行。
      hasExplicitIsRead ? (release.is_read ? 1 : 0) : 0,
      assetsValue,
      repoId,
      repoFullName,
      repoName,
      release.zipball_url ?? null,
      release.tarball_url ?? null,
    );
    totalChanges += result?.changes ?? 0;
    count++;
  }

  if (totalChanges > 0) {
    bumpSyncRevisions(db, 'releases');
  }

  return count;
}

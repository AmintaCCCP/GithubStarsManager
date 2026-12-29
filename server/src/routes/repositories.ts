import { Router } from 'express';
import { getDb } from '../db/connection.js';
import { parseJsonColumn } from '../db/jsonColumn.js';
import {
  bumpSyncRevisions,
  checkSliceNotModified,
  runInTransaction,
  type SyncSlice,
} from '../services/syncRevisions.js';

const router = Router();

/**
 * 把 GitHub 的 license 值统一为 SPDX id 字符串或 null。
 * 接受三种形态：GitHub 原始对象 `{ key, spdx_id, name, url }`、已规范化的字符串、null。
 * 优先取 spdx_id（如 "MIT"），无则回退 key（如 "Other" → "NOASSERTION" 由前端归一化处理）。
 */
function toLicenseSpdxId(license: unknown): string | null {
  if (license == null) return null;
  if (typeof license === 'string') return license.trim() || null;
  if (typeof license === 'object') {
    // 运行时校验：malformed 备份/第三方源可能把 spdx_id/key 写成非字符串
    const l = license as { spdx_id?: unknown; key?: unknown };
    const spdx = typeof l.spdx_id === 'string' ? l.spdx_id.trim() : '';
    const key = typeof l.key === 'string' ? l.key.trim() : '';
    return spdx || key || null;
  }
  return null;
}

export const DESCRIPTION_DISPLAY_VALUES: readonly string[] = ['follow', 'ai', 'original'];
export const TAGS_DISPLAY_VALUES: readonly string[] = ['follow', 'ai', 'topics'];
export const ADOPTION_STATUS_VALUES: readonly string[] = [
  'inbox',
  'evaluating',
  'in_use',
  'reference',
  'deprecated',
];

export function toAdoptionStatus(value: unknown): string | null {
  return typeof value === 'string' && ADOPTION_STATUS_VALUES.includes(value) ? value : null;
}

function toTrimmedNullableText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/** Normalize a per-repo display preference: only values allowed for the field are stored, anything else means "follow". */
export function toDisplayPref(value: unknown, allowed: readonly string[]): string | null {
  return typeof value === 'string' && allowed.includes(value) ? value : null;
}

/** Transform a database row into the API response shape, parsing JSON columns. */
function transformRepo(row: Record<string, unknown>) {
  return {
    id: row.id,
    name: row.name,
    full_name: row.full_name,
    description: row.description,
    html_url: row.html_url,
    stargazers_count: row.stargazers_count,
    language: row.language,
    created_at: row.created_at,
    updated_at: row.updated_at,
    pushed_at: row.pushed_at,
    starred_at: row.starred_at,
    owner: { login: row.owner_login, avatar_url: row.owner_avatar_url },
    topics: parseJsonColumn(row.topics),
    ai_summary: row.ai_summary,
    ai_tags: parseJsonColumn(row.ai_tags),
    ai_platforms: parseJsonColumn(row.ai_platforms),
    analyzed_at: row.analyzed_at,
    analysis_failed: !!row.analysis_failed,
    custom_description: row.custom_description,
    custom_alias: row.custom_alias ?? undefined,
    custom_notes: row.custom_notes ?? undefined,
    // null 表示「未自定义」；空数组才是「明确清空」。二者语义不同，缺省时不能返回 []。
    custom_tags: row.custom_tags ? parseJsonColumn(row.custom_tags) : undefined,
    custom_category: row.custom_category ?? undefined,
    category_locked: !!row.category_locked,
    // 显式返回 null（而非省略字段），让客户端把「已重置为跟随」同步给其他设备。
    description_display: row.description_display ?? null,
    tags_display: row.tags_display ?? null,
    last_edited: row.last_edited,
    subscribed_to_releases: !!row.subscribed_to_releases,
    vector_indexed_at: row.vector_indexed_at ?? undefined,
    license: row.license ?? null,
    vector_indexed_license: row.vector_indexed_license ?? null,
    adoption_status: row.adoption_status ?? undefined,
    adoption_updated_at: row.adoption_updated_at ?? undefined,
    starred_version: row.starred_version ?? undefined,
    adoption_note_version: row.adoption_note_version ?? undefined,
  };
}

// GET /api/repositories
router.get('/api/repositories', (req, res) => {
  try {
    const db = getDb();
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(10000, Math.max(1, parseInt(req.query.limit as string) || 100));
    const search = req.query.search as string | undefined;
    const variant = `p=${page}:l=${limit}:s=${search ?? ''}`;
    if (checkSliceNotModified(req, res, db, 'repos', variant)) {
      return;
    }
    const offset = (page - 1) * limit;

    let sql = 'SELECT * FROM repositories';
    const params: unknown[] = [];

    if (search) {
      const escaped = search.replace(/[%_\\]/g, '\\$&');
      sql +=
        " WHERE name LIKE ? ESCAPE '\\' OR full_name LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR ai_summary LIKE ? ESCAPE '\\' OR ai_tags LIKE ? ESCAPE '\\' OR custom_alias LIKE ? ESCAPE '\\' OR custom_notes LIKE ? ESCAPE '\\'";
      const searchPattern = `%${escaped}%`;
      params.push(
        searchPattern,
        searchPattern,
        searchPattern,
        searchPattern,
        searchPattern,
        searchPattern,
        searchPattern,
      );
    }

    sql += ' ORDER BY stargazers_count DESC LIMIT ? OFFSET ?';
    params.push(limit, offset);

    const rows = db.prepare(sql).all(...params) as Record<string, unknown>[];
    const repositories = rows.map(transformRepo);

    const countSql = search
      ? "SELECT COUNT(*) as total FROM repositories WHERE name LIKE ? ESCAPE '\\' OR full_name LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR ai_summary LIKE ? ESCAPE '\\' OR ai_tags LIKE ? ESCAPE '\\' OR custom_alias LIKE ? ESCAPE '\\' OR custom_notes LIKE ? ESCAPE '\\'"
      : 'SELECT COUNT(*) as total FROM repositories';
    const countParams = search ? Array(7).fill(`%${search.replace(/[%_\\]/g, '\\$&')}%`) : [];
    const countRow = db.prepare(countSql).get(...countParams) as { total: number };

    res.json({ repositories, total: countRow.total, page, limit });
  } catch (err) {
    console.error('GET /api/repositories error:', err);
    res
      .status(500)
      .json({ error: 'Failed to fetch repositories', code: 'FETCH_REPOSITORIES_FAILED' });
  }
});

// PUT /api/repositories (bulk upsert)
router.put('/api/repositories', (req, res) => {
  try {
    const db = getDb();
    const { repositories } = req.body as { repositories: Record<string, unknown>[] };
    if (!Array.isArray(repositories)) {
      res
        .status(400)
        .json({ error: 'repositories array required', code: 'REPOSITORIES_ARRAY_REQUIRED' });
      return;
    }

    // 验证每个仓库的ID
    for (const repo of repositories) {
      if (!repo.id || typeof repo.id !== 'number' || repo.id <= 0) {
        res.status(400).json({
          error: 'Each repository must have a valid positive integer id',
          code: 'INVALID_REPOSITORY_ID',
        });
        return;
      }
      if (!repo.full_name || typeof repo.full_name !== 'string') {
        res.status(400).json({
          error: 'Each repository must have a valid full_name',
          code: 'INVALID_REPOSITORY_FULL_NAME',
        });
        return;
      }
      if (!repo.name || typeof repo.name !== 'string') {
        res.status(400).json({
          error: 'Each repository must have a valid name',
          code: 'INVALID_REPOSITORY_NAME',
        });
        return;
      }
      const owner = repo.owner as Record<string, unknown> | undefined;
      if (!owner || typeof owner.login !== 'string' || typeof owner.avatar_url !== 'string') {
        res.status(400).json({
          error: 'Each repository must have a valid owner with login and avatar_url',
          code: 'INVALID_REPOSITORY_OWNER',
        });
        return;
      }
      if (!repo.html_url || typeof repo.html_url !== 'string') {
        res.status(400).json({
          error: 'Each repository must have a valid html_url',
          code: 'INVALID_REPOSITORY_HTML_URL',
        });
        return;
      }
      if (typeof repo.stargazers_count !== 'number' || repo.stargazers_count < 0) {
        res.status(400).json({
          error: 'Each repository must have a valid non-negative stargazers_count',
          code: 'INVALID_STARGAZERS_COUNT',
        });
        return;
      }
      // 校验 vector_indexed_at：允许 null/undefined 或合法 ISO 8601 字符串
      if (
        repo.vector_indexed_at !== null &&
        repo.vector_indexed_at !== undefined &&
        repo.vector_indexed_at !== ''
      ) {
        if (
          typeof repo.vector_indexed_at !== 'string' ||
          isNaN(Date.parse(repo.vector_indexed_at))
        ) {
          res.status(400).json({
            error: 'vector_indexed_at must be an ISO 8601 string or null',
            code: 'INVALID_VECTOR_INDEXED_AT',
          });
          return;
        }
      }
    }

    const stmt = db.prepare(`
      INSERT INTO repositories (
        id, name, full_name, description, html_url, stargazers_count, language,
        created_at, updated_at, pushed_at, starred_at,
        owner_login, owner_avatar_url, topics,
        ai_summary, ai_tags, ai_platforms, analyzed_at, analysis_failed,
        custom_description, custom_alias, custom_notes, custom_tags, custom_category, category_locked, last_edited,
        subscribed_to_releases, vector_indexed_at, license, vector_indexed_license,
        description_display, tags_display,
        adoption_status, adoption_updated_at, starred_version, adoption_note_version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        full_name = excluded.full_name,
        description = excluded.description,
        html_url = excluded.html_url,
        stargazers_count = excluded.stargazers_count,
        language = excluded.language,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        pushed_at = excluded.pushed_at,
        starred_at = excluded.starred_at,
        owner_login = excluded.owner_login,
        owner_avatar_url = excluded.owner_avatar_url,
        topics = excluded.topics,
        ai_summary = CASE WHEN excluded.ai_summary IS NOT NULL AND excluded.ai_summary != '' THEN excluded.ai_summary ELSE repositories.ai_summary END,
        ai_tags = CASE WHEN excluded.ai_tags IS NOT NULL AND excluded.ai_tags != '[]' THEN excluded.ai_tags ELSE repositories.ai_tags END,
        ai_platforms = CASE WHEN excluded.ai_platforms IS NOT NULL AND excluded.ai_platforms != '[]' THEN excluded.ai_platforms ELSE repositories.ai_platforms END,
        analyzed_at = CASE WHEN excluded.analyzed_at IS NOT NULL AND excluded.analyzed_at != '' THEN excluded.analyzed_at ELSE repositories.analyzed_at END,
        analysis_failed = excluded.analysis_failed,
        -- 同步只接收整仓快照：字段缺省即表示客户端已无自定义内容，须照实覆盖，
        -- 否则「跟随列表设置/显示AI」保存后的清空无法同步到后端（#565）。
        custom_description = excluded.custom_description,
        custom_alias = excluded.custom_alias,
        custom_notes = excluded.custom_notes,
        custom_tags = excluded.custom_tags,
        custom_category = excluded.custom_category,
        category_locked = excluded.category_locked,
        description_display = excluded.description_display,
        tags_display = excluded.tags_display,
        last_edited = CASE WHEN excluded.last_edited IS NOT NULL AND excluded.last_edited != '' THEN excluded.last_edited ELSE repositories.last_edited END,
        subscribed_to_releases = excluded.subscribed_to_releases,
        vector_indexed_at = excluded.vector_indexed_at,
        -- vector_indexed_license 是「上次向量索引时采用的 license」的照实记录，
        -- 仅由索引流程（PATCH）写入；批量 upsert/sync 一律保留已存储值，避免被
        -- 同步流写入的当前 license 覆盖而破坏增量变更检测。
        vector_indexed_license = COALESCE(repositories.vector_indexed_license, excluded.vector_indexed_license),
        -- 区分「省略 license 字段」与「显式提供 null/对象」：
        -- 旧客户端/旧备份不含 license 字段时（@licenseProvided = 0）保留已存储值；
        -- 显式提供时（@licenseProvided = 1）采用归一化后的 excluded.license（含 null 清空）。
        license = CASE WHEN @licenseProvided IS 1 THEN excluded.license ELSE repositories.license END,
        -- 采纳元数据同样区分省略与显式提供（含 null 清空），避免同步/旧客户端误清空。
        adoption_status = CASE WHEN @adoptionStatusProvided IS 1 THEN excluded.adoption_status ELSE repositories.adoption_status END,
        adoption_updated_at = CASE WHEN @adoptionUpdatedAtProvided IS 1 THEN excluded.adoption_updated_at ELSE repositories.adoption_updated_at END,
        starred_version = CASE WHEN @starredVersionProvided IS 1 THEN excluded.starred_version ELSE repositories.starred_version END,
        adoption_note_version = CASE WHEN @adoptionNoteVersionProvided IS 1 THEN excluded.adoption_note_version ELSE repositories.adoption_note_version END
      WHERE
        repositories.name IS NOT excluded.name OR
        repositories.full_name IS NOT excluded.full_name OR
        repositories.description IS NOT excluded.description OR
        repositories.html_url IS NOT excluded.html_url OR
        repositories.stargazers_count IS NOT excluded.stargazers_count OR
        repositories.language IS NOT excluded.language OR
        repositories.created_at IS NOT excluded.created_at OR
        repositories.updated_at IS NOT excluded.updated_at OR
        repositories.pushed_at IS NOT excluded.pushed_at OR
        repositories.starred_at IS NOT excluded.starred_at OR
        repositories.owner_login IS NOT excluded.owner_login OR
        repositories.owner_avatar_url IS NOT excluded.owner_avatar_url OR
        repositories.topics IS NOT excluded.topics OR
        repositories.ai_summary IS NOT (CASE WHEN excluded.ai_summary IS NOT NULL AND excluded.ai_summary != '' THEN excluded.ai_summary ELSE repositories.ai_summary END) OR
        repositories.ai_tags IS NOT (CASE WHEN excluded.ai_tags IS NOT NULL AND excluded.ai_tags != '[]' THEN excluded.ai_tags ELSE repositories.ai_tags END) OR
        repositories.ai_platforms IS NOT (CASE WHEN excluded.ai_platforms IS NOT NULL AND excluded.ai_platforms != '[]' THEN excluded.ai_platforms ELSE repositories.ai_platforms END) OR
        repositories.analyzed_at IS NOT (CASE WHEN excluded.analyzed_at IS NOT NULL AND excluded.analyzed_at != '' THEN excluded.analyzed_at ELSE repositories.analyzed_at END) OR
        repositories.analysis_failed IS NOT excluded.analysis_failed OR
        repositories.custom_description IS NOT excluded.custom_description OR
        repositories.custom_alias IS NOT excluded.custom_alias OR
        repositories.custom_notes IS NOT excluded.custom_notes OR
        repositories.custom_tags IS NOT excluded.custom_tags OR
        repositories.custom_category IS NOT excluded.custom_category OR
        repositories.category_locked IS NOT excluded.category_locked OR
        repositories.description_display IS NOT excluded.description_display OR
        repositories.tags_display IS NOT excluded.tags_display OR
        repositories.last_edited IS NOT (CASE WHEN excluded.last_edited IS NOT NULL AND excluded.last_edited != '' THEN excluded.last_edited ELSE repositories.last_edited END) OR
        repositories.subscribed_to_releases IS NOT excluded.subscribed_to_releases OR
        repositories.vector_indexed_at IS NOT excluded.vector_indexed_at OR
        repositories.vector_indexed_license IS NOT COALESCE(repositories.vector_indexed_license, excluded.vector_indexed_license) OR
        repositories.license IS NOT (CASE WHEN @licenseProvided IS 1 THEN excluded.license ELSE repositories.license END) OR
        repositories.adoption_status IS NOT (CASE WHEN @adoptionStatusProvided IS 1 THEN excluded.adoption_status ELSE repositories.adoption_status END) OR
        repositories.adoption_updated_at IS NOT (CASE WHEN @adoptionUpdatedAtProvided IS 1 THEN excluded.adoption_updated_at ELSE repositories.adoption_updated_at END) OR
        repositories.starred_version IS NOT (CASE WHEN @starredVersionProvided IS 1 THEN excluded.starred_version ELSE repositories.starred_version END) OR
        repositories.adoption_note_version IS NOT (CASE WHEN @adoptionNoteVersionProvided IS 1 THEN excluded.adoption_note_version ELSE repositories.adoption_note_version END)
    `);

    const deleteAllReleases = db.prepare('DELETE FROM releases');
    const deleteAllRepositories = db.prepare('DELETE FROM repositories');

    const upsert = db.transaction(() => {
      const isFullSync = Boolean(req.body?.isFullSync);
      let repoChanges = 0;
      let releaseChanges = 0;

      if (isFullSync) {
        const repoIds = repositories
          .map((repo) => repo.id)
          .filter((id): id is number => typeof id === 'number');

        if (repoIds.length === 0) {
          releaseChanges += deleteAllReleases.run().changes;
          repoChanges += deleteAllRepositories.run().changes;
          const changedSlices: SyncSlice[] = [];
          if (repoChanges > 0) changedSlices.push('repos');
          if (releaseChanges > 0) changedSlices.push('releases');
          bumpSyncRevisions(db, changedSlices);
          return 0;
        }

        // Use a transaction-scoped SQLite temp table instead of dynamic NOT IN (?, ...)
        // placeholders so full syncs work past SQLITE_MAX_VARIABLE_NUMBER (32,766) and
        // avoid recompiling variable-length SQL statements.
        db.exec('CREATE TEMP TABLE IF NOT EXISTS _gsm_sync_kept_repo_ids (id INTEGER PRIMARY KEY)');
        const clearKeptIds = db.prepare('DELETE FROM temp._gsm_sync_kept_repo_ids');
        const insertKeptId = db.prepare(
          'INSERT OR IGNORE INTO temp._gsm_sync_kept_repo_ids (id) VALUES (?)',
        );
        const deleteReleasesNotKept = db.prepare(
          'DELETE FROM releases WHERE NOT EXISTS (SELECT 1 FROM temp._gsm_sync_kept_repo_ids k WHERE k.id = releases.repo_id)',
        );
        const deleteRepositoriesNotKept = db.prepare(
          'DELETE FROM repositories WHERE NOT EXISTS (SELECT 1 FROM temp._gsm_sync_kept_repo_ids k WHERE k.id = repositories.id)',
        );

        clearKeptIds.run();
        for (const id of repoIds) {
          insertKeptId.run(id);
        }
        releaseChanges += deleteReleasesNotKept.run().changes;
        repoChanges += deleteRepositoriesNotKept.run().changes;
        clearKeptIds.run();
      }

      let count = 0;
      for (const repo of repositories) {
        const owner = repo.owner as { login?: string; avatar_url?: string } | undefined;
        // 仅当 payload 显式提供 license 字段时才覆盖已存储值；省略（旧客户端/旧备份）则保留。
        const licenseProvided = Object.hasOwn(repo, 'license') ? 1 : 0;
        const adoptionStatusProvided = Object.hasOwn(repo, 'adoption_status') ? 1 : 0;
        const adoptionUpdatedAtProvided = Object.hasOwn(repo, 'adoption_updated_at') ? 1 : 0;
        const starredVersionProvided = Object.hasOwn(repo, 'starred_version') ? 1 : 0;
        const adoptionNoteVersionProvided = Object.hasOwn(repo, 'adoption_note_version') ? 1 : 0;
        const result = stmt.run(
          repo.id,
          repo.name,
          repo.full_name,
          repo.description ?? null,
          repo.html_url,
          repo.stargazers_count ?? 0,
          repo.language ?? null,
          repo.created_at ?? null,
          repo.updated_at ?? null,
          repo.pushed_at ?? null,
          repo.starred_at ?? null,
          owner?.login ?? '',
          owner?.avatar_url ?? null,
          JSON.stringify(Array.isArray(repo.topics) ? repo.topics : []),
          repo.ai_summary ?? null,
          JSON.stringify(Array.isArray(repo.ai_tags) ? repo.ai_tags : []),
          JSON.stringify(Array.isArray(repo.ai_platforms) ? repo.ai_platforms : []),
          repo.analyzed_at ?? null,
          repo.analysis_failed === true || repo.analysis_failed === 1 ? 1 : 0,
          repo.custom_description ?? null,
          typeof repo.custom_alias === 'string' && repo.custom_alias.trim() !== ''
            ? repo.custom_alias.trim()
            : null,
          typeof repo.custom_notes === 'string' && repo.custom_notes !== ''
            ? repo.custom_notes
            : null,
          JSON.stringify(Array.isArray(repo.custom_tags) ? repo.custom_tags : []),
          repo.custom_category ?? null,
          repo.category_locked === true || repo.category_locked === 1 ? 1 : 0,
          repo.last_edited ?? null,
          repo.subscribed_to_releases === true || repo.subscribed_to_releases === 1 ? 1 : 0,
          repo.vector_indexed_at ?? null,
          toLicenseSpdxId(repo.license),
          // 备份中 vector_indexed_license 已是规范化的 SPDX id 字符串或 null；
          // 非 string 一律清空，避免奇怪类型破坏增量谓词的字符串比较。
          typeof repo.vector_indexed_license === 'string'
            ? repo.vector_indexed_license || null
            : null,
          toDisplayPref(repo.description_display, DESCRIPTION_DISPLAY_VALUES),
          toDisplayPref(repo.tags_display, TAGS_DISPLAY_VALUES),
          toAdoptionStatus(repo.adoption_status),
          toTrimmedNullableText(repo.adoption_updated_at),
          toTrimmedNullableText(repo.starred_version),
          toTrimmedNullableText(repo.adoption_note_version),
          {
            licenseProvided,
            adoptionStatusProvided,
            adoptionUpdatedAtProvided,
            starredVersionProvided,
            adoptionNoteVersionProvided,
          },
        );
        repoChanges += result.changes;
        count++;
      }

      const changedSlices: SyncSlice[] = [];
      if (repoChanges > 0) changedSlices.push('repos');
      if (releaseChanges > 0) changedSlices.push('releases');
      bumpSyncRevisions(db, changedSlices);

      return count;
    });

    const count = upsert();
    res.json({ upserted: count });
  } catch (err) {
    console.error('PUT /api/repositories error:', err);
    res
      .status(500)
      .json({ error: 'Failed to upsert repositories', code: 'UPSERT_REPOSITORIES_FAILED' });
  }
});

// PATCH /api/repositories/:id
router.patch('/api/repositories/:id', (req, res) => {
  try {
    const db = getDb();
    const id = parseInt(req.params.id);
    const updates = req.body as Record<string, unknown>;

    const allowedFields: Record<string, (v: unknown) => unknown> = {
      ai_summary: (v) => v,
      ai_tags: (v) => JSON.stringify(Array.isArray(v) ? v : []),
      ai_platforms: (v) => JSON.stringify(Array.isArray(v) ? v : []),
      analyzed_at: (v) => v,
      analysis_failed: (v) => (v === true || v === 1 ? 1 : 0),
      custom_description: (v) => v,
      custom_alias: (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null),
      custom_notes: (v) => (typeof v === 'string' && v !== '' ? v : null),
      custom_tags: (v) => JSON.stringify(Array.isArray(v) ? v : []),
      custom_category: (v) => v,
      category_locked: (v) => (v === true || v === 1 ? 1 : 0),
      description_display: (v) => toDisplayPref(v, DESCRIPTION_DISPLAY_VALUES),
      tags_display: (v) => toDisplayPref(v, TAGS_DISPLAY_VALUES),
      last_edited: (v) => v,
      subscribed_to_releases: (v) => (v === true || v === 1 ? 1 : 0),
      // 规范化：null/undefined/空字符串 → null；仅接受字符串（ISO 时间戳）
      vector_indexed_at: (v) => (v === null || v === undefined || v === '' ? null : v),
      // vector_indexed_license：规范化为 SPDX id 字符串或 null；非字符串一律清空。
      vector_indexed_license: (v) =>
        v === null || v === undefined || v === '' || typeof v !== 'string' ? null : v,
      description: (v) => v,
      name: (v) => v,
      adoption_status: (v) => toAdoptionStatus(v),
      adoption_updated_at: (v) => toTrimmedNullableText(v),
      starred_version: (v) => toTrimmedNullableText(v),
      adoption_note_version: (v) => toTrimmedNullableText(v),
    };

    // 校验 vector_indexed_at 类型：只允许 null 或 ISO 8601 字符串，拒绝数字/布尔/对象/非日期字符串
    if ('vector_indexed_at' in updates) {
      const v = updates.vector_indexed_at;
      if (
        v !== null &&
        v !== undefined &&
        v !== '' &&
        (typeof v !== 'string' || isNaN(Date.parse(v)))
      ) {
        res.status(400).json({
          error: 'vector_indexed_at must be an ISO string or null',
          code: 'INVALID_VECTOR_INDEXED_AT',
        });
        return;
      }
    }

    const setClauses: string[] = [];
    const values: unknown[] = [];

    for (const [key, transform] of Object.entries(allowedFields)) {
      if (key in updates) {
        setClauses.push(`${key} = ?`);
        values.push(transform(updates[key]));
      }
    }

    if (setClauses.length === 0) {
      res.status(400).json({ error: 'No valid fields to update', code: 'NO_VALID_FIELDS' });
      return;
    }

    values.push(id);
    runInTransaction(db, () => {
      const result = db
        .prepare(`UPDATE repositories SET ${setClauses.join(', ')} WHERE id = ?`)
        .run(...values);
      if (result.changes > 0) {
        bumpSyncRevisions(db, 'repos');
      }
    });

    const row = db.prepare('SELECT * FROM repositories WHERE id = ?').get(id) as
      Record<string, unknown> | undefined;
    if (!row) {
      res.status(404).json({ error: 'Repository not found', code: 'REPOSITORY_NOT_FOUND' });
      return;
    }
    res.json(transformRepo(row));
  } catch (err) {
    console.error('PATCH /api/repositories error:', err);
    res
      .status(500)
      .json({ error: 'Failed to update repository', code: 'UPDATE_REPOSITORY_FAILED' });
  }
});

// POST /api/repositories/batch-delete
router.post('/api/repositories/batch-delete', (req, res) => {
  try {
    const ids = (req.body as { ids?: unknown } | undefined)?.ids;
    if (!Array.isArray(ids)) {
      res.status(400).json({ error: 'ids array required', code: 'IDS_ARRAY_REQUIRED' });
      return;
    }

    const uniqueIds = new Set<number>();
    for (const id of ids) {
      if (typeof id !== 'number' || !Number.isInteger(id) || !Number.isSafeInteger(id) || id <= 0) {
        res.status(400).json({
          error: 'Each id must be a valid positive integer',
          code: 'INVALID_REPOSITORY_ID',
        });
        return;
      }
      uniqueIds.add(id);
    }

    if (uniqueIds.size === 0) {
      res.json({ deleted: 0, releasesDeleted: 0 });
      return;
    }

    const db = getDb();
    const deleteReleases = db.prepare('DELETE FROM releases WHERE repo_id = ?');
    const deleteRepo = db.prepare('DELETE FROM repositories WHERE id = ?');

    const deleteBatch = db.transaction(() => {
      let releasesDeleted = 0;
      let deleted = 0;
      for (const id of uniqueIds) {
        const releaseResult = deleteReleases.run(id);
        const repoResult = deleteRepo.run(id);
        releasesDeleted += releaseResult.changes;
        deleted += repoResult.changes;
      }
      const changedSlices: SyncSlice[] = [];
      if (deleted > 0) changedSlices.push('repos');
      if (releasesDeleted > 0) changedSlices.push('releases');
      bumpSyncRevisions(db, changedSlices);
      return { deleted, releasesDeleted };
    });

    const result = deleteBatch();
    res.json(result);
  } catch (err) {
    console.error('POST /api/repositories/batch-delete error:', err);
    res.status(500).json({
      error: 'Failed to batch delete repositories',
      code: 'BATCH_DELETE_REPOSITORIES_FAILED',
    });
  }
});

// DELETE /api/repositories/:id
router.delete('/api/repositories/:id', (req, res) => {
  try {
    const idStr = req.params.id;
    if (!/^\d+$/.test(idStr)) {
      res
        .status(400)
        .json({ error: 'Valid repository id required', code: 'INVALID_REPOSITORY_ID' });
      return;
    }
    const id = parseInt(idStr, 10);

    if (isNaN(id) || id <= 0) {
      res
        .status(400)
        .json({ error: 'Valid repository id required', code: 'INVALID_REPOSITORY_ID' });
      return;
    }

    const db = getDb();
    const deleteReleases = db.prepare('DELETE FROM releases WHERE repo_id = ?');
    const deleteRepo = db.prepare('DELETE FROM repositories WHERE id = ?');

    const deleteAll = db.transaction(() => {
      const releaseResult = deleteReleases.run(id);
      const repoResult = deleteRepo.run(id);
      const changedSlices: SyncSlice[] = [];
      if (repoResult.changes > 0) changedSlices.push('repos');
      if (releaseResult.changes > 0) changedSlices.push('releases');
      bumpSyncRevisions(db, changedSlices);

      return {
        releasesDeleted: releaseResult.changes,
        repoDeleted: repoResult.changes,
      };
    });

    const result = deleteAll();

    if (result.repoDeleted === 0) {
      res.status(404).json({ error: 'Repository not found', code: 'REPOSITORY_NOT_FOUND' });
      return;
    }

    res.json({
      deleted: true,
      id,
      releasesDeleted: result.releasesDeleted,
    });
  } catch (err) {
    console.error('DELETE /api/repositories/:id error:', err);
    res
      .status(500)
      .json({ error: 'Failed to delete repository', code: 'DELETE_REPOSITORY_FAILED' });
  }
});

export default router;

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-repos-notes-alias-'));
process.env.DB_PATH = path.join(tmpDir, 'data.db');
process.env.ENCRYPTION_KEY = 'b'.repeat(64);
process.env.API_SECRET = 'test-repos-notes-alias-secret';

async function canOpenSqlite(): Promise<boolean> {
  try {
    const Database = (await import('better-sqlite3')).default;
    const db = new Database(':memory:');
    db.close();
    return true;
  } catch {
    return false;
  }
}

const dbAvailable = await canOpenSqlite();
const describeIfDb = dbAvailable ? describe : describe.skip;

function makeRepo(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: `repo-${id}`,
    full_name: `owner/repo-${id}`,
    description: `Description ${id}`,
    html_url: `https://github.com/owner/repo-${id}`,
    stargazers_count: id * 100,
    language: 'TypeScript',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-02T00:00:00.000Z',
    pushed_at: '2026-01-03T00:00:00.000Z',
    starred_at: '2026-01-04T00:00:00.000Z',
    owner: { login: 'owner', avatar_url: `https://avatars.githubusercontent.com/u/${id}` },
    topics: ['ts'],
    ai_summary: `Summary ${id}`,
    ai_tags: ['tag-a'],
    ai_platforms: ['web'],
    analyzed_at: '2026-01-05T00:00:00.000Z',
    analysis_failed: false,
    custom_description: null,
    custom_alias: null,
    custom_notes: null,
    custom_tags: [],
    custom_category: null,
    category_locked: false,
    description_display: null,
    tags_display: null,
    last_edited: null,
    subscribed_to_releases: false,
    vector_indexed_at: null,
    license: 'MIT',
    vector_indexed_license: null,
    ...overrides,
  };
}

describeIfDb('Repository custom_alias and custom_notes SQLite persistence & search', () => {
  let app: express.Express;
  let conn: typeof import('../../src/db/connection.js');

  beforeAll(async () => {
    conn = await import('../../src/db/connection.js');
    const migrations = await import('../../src/db/migrations.js');
    const { default: repositoriesRouter } = await import('../../src/routes/repositories.js');

    const db = conn.getDb();
    migrations.runMigrations(db);

    app = express();
    app.use(express.json({ limit: '50mb' }));
    app.use(repositoriesRouter);
  });

  beforeEach(() => {
    const db = conn.getDb();
    db.exec('DELETE FROM repositories;');
  });

  afterAll(() => {
    try {
      conn.closeDb();
    } catch {
      /* ignore */
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('persists custom_alias and custom_notes via PUT /api/repositories and returns them on GET', async () => {
    const repo = makeRepo(101, {
      custom_alias: '核心状态管理库',
      custom_notes: '## 选型备注\n- 支持 TypeScript 严格推断\n- 适合中大型桌面应用',
    });

    await request(app)
      .put('/api/repositories')
      .send({ repositories: [repo], isFullSync: true })
      .expect(200);

    const res = await request(app).get('/api/repositories').expect(200);
    expect(res.body.repositories).toHaveLength(1);
    expect(res.body.repositories[0].custom_alias).toBe('核心状态管理库');
    expect(res.body.repositories[0].custom_notes).toBe(
      '## 选型备注\n- 支持 TypeScript 严格推断\n- 适合中大型桌面应用',
    );
  });

  it('updates custom_alias and custom_notes via PATCH /api/repositories/:id', async () => {
    await request(app)
      .put('/api/repositories')
      .send({ repositories: [makeRepo(202)], isFullSync: true })
      .expect(200);

    await request(app)
      .patch('/api/repositories/202')
      .send({
        custom_alias: '离线向量检索引擎',
        custom_notes: '### 压测记录\n10 万条记录平均耗时 < 15ms',
      })
      .expect(200);

    const res = await request(app).get('/api/repositories').expect(200);
    expect(res.body.repositories[0].custom_alias).toBe('离线向量检索引擎');
    expect(res.body.repositories[0].custom_notes).toBe('### 压测记录\n10 万条记录平均耗时 < 15ms');
  });

  it('matches custom_alias and custom_notes in GET /api/repositories?search=...', async () => {
    await request(app)
      .put('/api/repositories')
      .send({
        repositories: [
          makeRepo(301, {
            custom_alias: '极速构建器',
            custom_notes: '默认启用增量缓存',
          }),
          makeRepo(302, {
            custom_alias: '日志采集代理',
            custom_notes: '部署时需要注意 FluentBit 内存上限',
          }),
        ],
        isFullSync: true,
      })
      .expect(200);

    const byAlias = await request(app)
      .get('/api/repositories')
      .query({ search: '极速构建器' })
      .expect(200);
    expect(byAlias.body.repositories.map((r: { id: number }) => r.id)).toEqual([301]);

    const byNotes = await request(app)
      .get('/api/repositories')
      .query({ search: 'FluentBit' })
      .expect(200);
    expect(byNotes.body.repositories.map((r: { id: number }) => r.id)).toEqual([302]);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';

interface WorkerVectorRecord {
  id: string;
  values: number[];
  metadata?: Record<string, unknown>;
}

interface WorkerEnv {
  AUTH_TOKEN: string;
  VECTORIZE: {
    describe: () => Promise<{ vectorCount: number; dimensions: number }>;
    getByIds?: (ids: string[]) => Promise<WorkerVectorRecord[]>;
  };
}

interface WorkerModule {
  default: {
    fetch: (request: Request, env: WorkerEnv) => Promise<Response>;
  };
}

const AUTH_TOKEN = 'test-worker-token-for-get-by-ids';

const workerEntrypoints = [
  { name: 'cloudflare-worker/src/index.ts', path: '../../cloudflare-worker/src/index.ts' },
  { name: 'cloudflare-worker/worker.js', path: '../../cloudflare-worker/worker.js' },
] as const;

describe.each(workerEntrypoints)('Cloudflare Worker POST /get-by-ids ($name)', ({ path }) => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function loadWorker() {
    const mod = await vi.importActual<WorkerModule>(path);
    return mod.default;
  }

  it('chunks getByIds calls by 20, deduplicates ids, and strips vector values', async () => {
    const worker = await loadWorker();
    const getByIds = vi.fn(async (ids: string[]) =>
      ids
        .filter((id) => Number(id) % 2 === 0)
        .map((id) => ({
          id,
          values: [0.1, 0.2, 0.3],
          metadata: { full_name: `owner/repo-${id}`, license: 'MIT' },
        })),
    );
    const env: WorkerEnv = {
      AUTH_TOKEN,
      VECTORIZE: {
        describe: vi.fn().mockResolvedValue({ vectorCount: 45, dimensions: 1536 }),
        getByIds,
      },
    };

    const rawIds = [...Array.from({ length: 45 }, (_, index) => String(index + 1)), '2', ' 4 ', ''];
    const res = await worker.fetch(
      new Request('https://worker.local/get-by-ids', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${AUTH_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ids: rawIds }),
      }),
      env,
    );

    expect(res.status).toBe(200);
    // 45 unique IDs -> 3 Vectorize calls (20 + 20 + 5)
    expect(getByIds).toHaveBeenCalledTimes(3);
    expect(getByIds.mock.calls[0][0]).toHaveLength(20);
    expect(getByIds.mock.calls[1][0]).toHaveLength(20);
    expect(getByIds.mock.calls[2][0]).toHaveLength(5);

    const payload = (await res.json()) as {
      success: boolean;
      records: Array<{ id: string; metadata: Record<string, unknown> | null; values?: unknown }>;
    };
    expect(payload.success).toBe(true);
    expect(payload.records).toHaveLength(22);
    expect(payload.records[0]).toEqual({
      id: '2',
      metadata: { full_name: 'owner/repo-2', license: 'MIT' },
    });
    expect(payload.records[0].values).toBeUndefined();
  });

  it('rejects missing ids array or batches over 200 unique ids with 400', async () => {
    const worker = await loadWorker();
    const getByIds = vi.fn().mockResolvedValue([]);
    const env: WorkerEnv = {
      AUTH_TOKEN,
      VECTORIZE: {
        describe: vi.fn().mockResolvedValue({ vectorCount: 0, dimensions: 1536 }),
        getByIds,
      },
    };

    const missingRes = await worker.fetch(
      new Request('https://worker.local/get-by-ids', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${AUTH_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      }),
      env,
    );
    expect(missingRes.status).toBe(400);

    const oversizedIds = Array.from({ length: 201 }, (_, index) => String(index + 1));
    const oversizedRes = await worker.fetch(
      new Request('https://worker.local/get-by-ids', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${AUTH_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ids: oversizedIds }),
      }),
      env,
    );
    expect(oversizedRes.status).toBe(400);
    expect(getByIds).not.toHaveBeenCalled();
  });

  it('returns 501 when VECTORIZE.getByIds binding is unavailable', async () => {
    const worker = await loadWorker();
    const env: WorkerEnv = {
      AUTH_TOKEN,
      VECTORIZE: {
        describe: vi.fn().mockResolvedValue({ vectorCount: 10, dimensions: 1536 }),
      },
    };

    const res = await worker.fetch(
      new Request('https://worker.local/get-by-ids', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${AUTH_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ids: ['1'] }),
      }),
      env,
    );
    expect(res.status).toBe(501);
  });
});

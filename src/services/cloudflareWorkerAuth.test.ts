import { afterEach, describe, expect, it, vi } from 'vitest';

interface WorkerEnv {
  AUTH_TOKEN?: string;
  VECTORIZE: {
    describe: () => Promise<{ vectorCount: number; dimensions: number }>;
  };
}

interface WorkerModule {
  default: {
    fetch: (request: Request, env: WorkerEnv) => Promise<Response>;
  };
}

const MARKER_TOKEN = 'marker-auth-token-0123456789abcdef';

function createMockEnv(authToken?: string): WorkerEnv {
  return {
    AUTH_TOKEN: authToken,
    VECTORIZE: {
      describe: vi.fn().mockResolvedValue({ vectorCount: 42, dimensions: 1536 }),
    },
  };
}

const workerEntrypoints = [
  { name: 'cloudflare-worker/src/index.ts', path: '../../cloudflare-worker/src/index.ts' },
  { name: 'cloudflare-worker/worker.js', path: '../../cloudflare-worker/worker.js' },
] as const;

describe.each(workerEntrypoints)('Cloudflare Worker auth ($name)', ({ path }) => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function loadWorker() {
    const mod = await vi.importActual<WorkerModule>(path);
    return mod.default;
  }

  it('allows valid Authorization: Bearer <token> requests', async () => {
    const worker = await loadWorker();
    const env = createMockEnv(MARKER_TOKEN);
    const res = await worker.fetch(
      new Request('https://worker.local/status', {
        headers: { Authorization: `Bearer ${MARKER_TOKEN}` },
      }),
      env,
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      success: true,
      vectorCount: 42,
      dimensions: 1536,
    });
    expect(env.VECTORIZE.describe).toHaveBeenCalledTimes(1);
  });

  it('preserves OPTIONS CORS preflight without Authorization header', async () => {
    const worker = await loadWorker();
    const env = createMockEnv(MARKER_TOKEN);
    const res = await worker.fetch(
      new Request('https://worker.local/status', { method: 'OPTIONS' }),
      env,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(res.headers.get('Access-Control-Allow-Headers')).toContain('Authorization');
    expect(env.VECTORIZE.describe).not.toHaveBeenCalled();
  });

  it('rejects requests missing the Authorization header with 401', async () => {
    const worker = await loadWorker();
    const env = createMockEnv(MARKER_TOKEN);
    const res = await worker.fetch(new Request('https://worker.local/status'), env);

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ success: false, error: 'Unauthorized' });
    expect(env.VECTORIZE.describe).not.toHaveBeenCalled();
  });

  it('rejects bare <token> without Bearer prefix with 401', async () => {
    const worker = await loadWorker();
    const env = createMockEnv(MARKER_TOKEN);
    const res = await worker.fetch(
      new Request('https://worker.local/status', {
        headers: { Authorization: MARKER_TOKEN },
      }),
      env,
    );

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ success: false, error: 'Unauthorized' });
    expect(env.VECTORIZE.describe).not.toHaveBeenCalled();
  });

  it('rejects Authorization header with embedded "Bearer " inside the token value with 401', async () => {
    const worker = await loadWorker();
    const env = createMockEnv(MARKER_TOKEN);
    const res = await worker.fetch(
      new Request('https://worker.local/status', {
        headers: { Authorization: 'marker-auth-Bearer token-0123456789abcdef' },
      }),
      env,
    );

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ success: false, error: 'Unauthorized' });
    expect(env.VECTORIZE.describe).not.toHaveBeenCalled();
  });

  it('rejects empty token after "Bearer " with 401', async () => {
    const worker = await loadWorker();
    const env = createMockEnv(MARKER_TOKEN);

    // Real Fetch Request trims trailing whitespace on header values ("Bearer " -> "Bearer")
    const fetchRes = await worker.fetch(
      new Request('https://worker.local/status', {
        headers: { Authorization: 'Bearer ' },
      }),
      env,
    );
    expect(fetchRes.status).toBe(401);

    // Also test a request whose headers.get returns literal "Bearer " with empty token slice
    const literalEmptyTokenRequest = {
      method: 'GET',
      url: 'https://worker.local/status',
      headers: {
        get: (name: string) => (name.toLowerCase() === 'authorization' ? 'Bearer ' : null),
      },
    } as unknown as Request;

    const literalRes = await worker.fetch(literalEmptyTokenRequest, env);
    expect(literalRes.status).toBe(401);
    expect(await literalRes.json()).toEqual({ success: false, error: 'Unauthorized' });
    expect(env.VECTORIZE.describe).not.toHaveBeenCalled();
  });

  it('rejects mismatched tokens of same and different lengths with 401', async () => {
    const worker = await loadWorker();
    const env = createMockEnv(MARKER_TOKEN);

    const sameLengthRes = await worker.fetch(
      new Request('https://worker.local/status', {
        headers: { Authorization: 'Bearer marker-auth-token-0123456789abcde0' },
      }),
      env,
    );
    expect(sameLengthRes.status).toBe(401);

    const differentLengthRes = await worker.fetch(
      new Request('https://worker.local/status', {
        headers: { Authorization: 'Bearer short' },
      }),
      env,
    );
    expect(differentLengthRes.status).toBe(401);
    expect(env.VECTORIZE.describe).not.toHaveBeenCalled();
  });

  it('fails closed with 500 when env.AUTH_TOKEN is missing or empty', async () => {
    const worker = await loadWorker();

    for (const missingToken of [undefined, '']) {
      const env = createMockEnv(missingToken);
      const res = await worker.fetch(
        new Request('https://worker.local/status', {
          headers: { Authorization: `Bearer ${MARKER_TOKEN}` },
        }),
        env,
      );

      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({
        success: false,
        error: 'Server auth not configured',
      });
      expect(env.VECTORIZE.describe).not.toHaveBeenCalled();
    }
  });

  it('uses crypto.subtle.timingSafeEqual with 32-byte SHA-256 digests when available', async () => {
    const worker = await loadWorker();
    const env = createMockEnv(MARKER_TOKEN);

    const timingSafeEqualSpy = vi.fn((a: ArrayBuffer, b: ArrayBuffer) => {
      const viewA = new Uint8Array(a);
      const viewB = new Uint8Array(b);
      if (viewA.byteLength !== viewB.byteLength) return false;
      let diff = 0;
      for (let i = 0; i < viewA.byteLength; i++) {
        diff |= viewA[i] ^ viewB[i];
      }
      return diff === 0;
    });

    const originalDescriptor = Object.getOwnPropertyDescriptor(crypto.subtle, 'timingSafeEqual');
    Object.defineProperty(crypto.subtle, 'timingSafeEqual', {
      value: timingSafeEqualSpy,
      configurable: true,
      writable: true,
    });

    try {
      const okRes = await worker.fetch(
        new Request('https://worker.local/status', {
          headers: { Authorization: `Bearer ${MARKER_TOKEN}` },
        }),
        env,
      );
      expect(okRes.status).toBe(200);

      const badRes = await worker.fetch(
        new Request('https://worker.local/status', {
          headers: { Authorization: 'Bearer wrong-token' },
        }),
        env,
      );
      expect(badRes.status).toBe(401);

      expect(timingSafeEqualSpy).toHaveBeenCalledTimes(2);
      for (const [argA, argB] of timingSafeEqualSpy.mock.calls) {
        expect(argA.byteLength).toBe(32);
        expect(argB.byteLength).toBe(32);
      }
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(crypto.subtle, 'timingSafeEqual', originalDescriptor);
      } else {
        delete (crypto.subtle as unknown as Record<string, unknown>).timingSafeEqual;
      }
    }
  });
});

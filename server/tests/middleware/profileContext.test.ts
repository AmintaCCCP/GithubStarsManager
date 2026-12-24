import { EventEmitter } from 'node:events';
import type { NextFunction, Request, Response } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const acquireProfileDbMock = vi.fn();
const releaseProfileDbMock = vi.fn();
const runWithDbInstanceMock = vi.fn();
const isValidProfileIdMock = vi.fn();

vi.mock('../../src/db/connection.js', () => ({
  acquireProfileDb: (...args: unknown[]) => acquireProfileDbMock(...args),
  releaseProfileDb: (...args: unknown[]) => releaseProfileDbMock(...args),
  runWithDbInstance: (...args: unknown[]) => runWithDbInstanceMock(...args),
  isValidProfileId: (...args: unknown[]) => isValidProfileIdMock(...args),
}));

const { bindProfileDbToRequest, profileContextMiddleware } =
  await import('../../src/middleware/profileContext.js');

function createMockResponse() {
  const emitter = new EventEmitter();
  const status = vi.fn().mockReturnThis();
  const json = vi.fn().mockReturnThis();
  const res = Object.assign(emitter, { status, json }) as unknown as Response & EventEmitter;
  return { res, status, json };
}

function createMockRequest(opts: { header?: string; method?: string; path?: string } = {}) {
  return {
    header: (name: string) => (name === 'X-GSM-Profile' ? opts.header : undefined),
    method: opts.method ?? 'GET',
    path: opts.path ?? '/repositories',
  } as unknown as Request;
}

describe('bindProfileDbToRequest', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    runWithDbInstanceMock.mockImplementation((_db: unknown, fn: () => void) => fn());
  });

  it('acquires profile DB, runs next inside ALS, and releases exactly once across finish and close', () => {
    const fakeDb = { id: 'db-1' };
    acquireProfileDbMock.mockReturnValue(fakeDb);
    const { res } = createMockResponse();
    const next = vi.fn() as unknown as NextFunction;

    bindProfileDbToRequest('p_alice', res, next);

    expect(acquireProfileDbMock).toHaveBeenCalledWith('p_alice');
    expect(runWithDbInstanceMock).toHaveBeenCalledWith(fakeDb, expect.any(Function));
    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith();
    expect(releaseProfileDbMock).not.toHaveBeenCalled();

    res.emit('finish');
    res.emit('close');
    res.emit('finish');

    expect(releaseProfileDbMock).toHaveBeenCalledTimes(1);
    expect(releaseProfileDbMock).toHaveBeenCalledWith('p_alice');
  });

  it('forwards error to next without registering release when acquireProfileDb throws', () => {
    const boom = new Error('open failed');
    acquireProfileDbMock.mockImplementation(() => {
      throw boom;
    });
    const { res } = createMockResponse();
    const next = vi.fn() as unknown as NextFunction;

    bindProfileDbToRequest('p_broken', res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith(boom);
    expect(runWithDbInstanceMock).not.toHaveBeenCalled();

    res.emit('finish');
    res.emit('close');
    expect(releaseProfileDbMock).not.toHaveBeenCalled();
  });

  it('releases once and forwards error when runWithDbInstance throws synchronously', () => {
    const fakeDb = { id: 'db-2' };
    const boom = new Error('sync middleware error');
    acquireProfileDbMock.mockReturnValue(fakeDb);
    runWithDbInstanceMock.mockImplementation(() => {
      throw boom;
    });
    const { res } = createMockResponse();
    const next = vi.fn() as unknown as NextFunction;

    bindProfileDbToRequest('p_err', res, next);

    expect(releaseProfileDbMock).toHaveBeenCalledTimes(1);
    expect(releaseProfileDbMock).toHaveBeenCalledWith('p_err');
    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith(boom);

    // Subsequent finish/close must not double-release
    res.emit('finish');
    res.emit('close');
    expect(releaseProfileDbMock).toHaveBeenCalledTimes(1);
  });
});

describe('profileContextMiddleware', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    runWithDbInstanceMock.mockImplementation((_db: unknown, fn: () => void) => fn());
  });

  it('passes through without acquiring DB when X-GSM-Profile is missing, empty, or default', () => {
    for (const header of [undefined, '', 'default']) {
      const req = createMockRequest({ header });
      const { res } = createMockResponse();
      const next = vi.fn() as unknown as NextFunction;

      profileContextMiddleware(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(acquireProfileDbMock).not.toHaveBeenCalled();
    }
  });

  it('returns 400 INVALID_PROFILE_HEADER for invalid profile IDs', () => {
    isValidProfileIdMock.mockReturnValue(false);
    const req = createMockRequest({ header: '../evil' });
    const { res, status, json } = createMockResponse();
    const next = vi.fn() as unknown as NextFunction;

    profileContextMiddleware(req, res, next);

    expect(status).toHaveBeenCalledWith(400);
    expect(json).toHaveBeenCalledWith({
      error: 'Invalid X-GSM-Profile header',
      code: 'INVALID_PROFILE_HEADER',
    });
    expect(next).not.toHaveBeenCalled();
    expect(acquireProfileDbMock).not.toHaveBeenCalled();
  });

  it('skips profile DB binding for GET /health and /profiles routes', () => {
    isValidProfileIdMock.mockReturnValue(true);
    for (const opts of [
      { header: 'p_alice', method: 'GET', path: '/health' },
      { header: 'p_alice', method: 'GET', path: '/profiles' },
      { header: 'p_alice', method: 'DELETE', path: '/profiles/p_bob' },
    ]) {
      const req = createMockRequest(opts);
      const { res } = createMockResponse();
      const next = vi.fn() as unknown as NextFunction;

      profileContextMiddleware(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(acquireProfileDbMock).not.toHaveBeenCalled();
    }
  });

  it('binds profile DB for valid non-bypass API requests', () => {
    isValidProfileIdMock.mockReturnValue(true);
    acquireProfileDbMock.mockReturnValue({ id: 'db-alice' });
    const req = createMockRequest({ header: 'p_alice', method: 'GET', path: '/repositories' });
    const { res } = createMockResponse();
    const next = vi.fn() as unknown as NextFunction;

    profileContextMiddleware(req, res, next);

    expect(acquireProfileDbMock).toHaveBeenCalledWith('p_alice');
    expect(next).toHaveBeenCalledTimes(1);
    res.emit('finish');
    expect(releaseProfileDbMock).toHaveBeenCalledTimes(1);
  });
});

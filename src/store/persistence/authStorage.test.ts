import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearPendingBackendSecret,
  readAuthMirror,
  readPendingBackendSecret,
  readSessionBackendSecret,
  writeAuthMirror,
  writePendingBackendSecret,
  writeSessionBackendSecret,
} from './authStorage';

const BACKEND_SECRET_SESSION_KEY = 'github-stars-manager-backend-secret';
const AUTH_MIRROR_KEY = 'github-stars-manager-auth';

describe('session backend-secret storage', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.removeItem(AUTH_MIRROR_KEY);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('writes, reads, and clears the session-scoped secret when storage is available', () => {
    writeSessionBackendSecret('session-secret');
    expect(readSessionBackendSecret()).toBe('session-secret');

    writeSessionBackendSecret(null);
    expect(window.sessionStorage.getItem(BACKEND_SECRET_SESSION_KEY)).toBeNull();
  });

  it('falls back safely when browsers block sessionStorage access', () => {
    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
      throw new DOMException('Storage is blocked', 'SecurityError');
    });

    expect(readSessionBackendSecret()).toBeNull();
    expect(() => writeSessionBackendSecret('session-secret')).not.toThrow();
    expect(() => writeSessionBackendSecret(null)).not.toThrow();
  });

  it('persists and clears pending backend secret inside the auth mirror without clobbering existing fields', () => {
    writeAuthMirror({
      user: null,
      githubToken: 'ghp_existing',
      backendApiSecret: 'live-secret',
    });

    writePendingBackendSecret('offline-candidate');
    expect(readPendingBackendSecret()).toBe('offline-candidate');
    expect(readAuthMirror()).toMatchObject({
      githubToken: 'ghp_existing',
      backendApiSecret: 'live-secret',
      pendingBackendApiSecret: 'offline-candidate',
    });

    clearPendingBackendSecret();
    expect(readPendingBackendSecret()).toBeNull();
    expect(readAuthMirror()).toEqual({
      user: null,
      githubToken: 'ghp_existing',
      backendApiSecret: 'live-secret',
    });
  });
});

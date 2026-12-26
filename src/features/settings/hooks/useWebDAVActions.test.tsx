import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useWebDAVActions } from './useWebDAVActions';
import { useAppStore } from '../../../store/useAppStore';

const mocks = vi.hoisted(() => ({
  useAppStore: vi.fn(),
  toast: vi.fn(),
  validateConfig: vi.fn(),
  testConnection: vi.fn(),
}));

vi.mock('../../../store/useAppStore', () => ({ useAppStore: mocks.useAppStore }));
vi.mock('../../../hooks/useDialog', () => ({ useDialog: () => ({ toast: mocks.toast }) }));
vi.mock('../../../services/webdavService', () => ({
  WebDAVService: class {
    static validateConfig = mocks.validateConfig;
    testConnection = mocks.testConnection;
  },
}));

const storeState = {
  language: 'zh',
  webdavConfigs: [] as Array<{ id: string; name: string }>,
  activeWebDAVConfig: null as string | null,
  addWebDAVConfig: vi.fn(),
  updateWebDAVConfig: vi.fn(),
  setActiveWebDAVConfig: vi.fn(),
};
const mockUseAppStore = vi.mocked(useAppStore);

describe('useWebDAVActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeState.webdavConfigs = [];
    storeState.activeWebDAVConfig = null;
    mocks.testConnection.mockResolvedValue({ success: true });
    mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
      selector ? selector(storeState) : storeState) as typeof useAppStore);
  });

  it('returns localized URL field error without emitting an error toast', () => {
    mocks.validateConfig.mockReturnValue(['WebDAV URL必须以 http:// 或 https:// 开头']);
    const { result } = renderHook(() => useWebDAVActions());

    let res!: ReturnType<typeof result.current.save>;
    act(() => {
      res = result.current.save(
        { name: 'Test', url: 'ftp://invalid', username: 'user', password: 'pass', path: '/' },
        null,
      );
    });

    expect(res).toEqual({
      ok: false,
      fieldErrors: { url: 'WebDAV URL必须以 http:// 或 https:// 开头' },
    });
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(storeState.addWebDAVConfig).not.toHaveBeenCalled();
  });

  it('maps multiple WebDAVService.validateConfig errors including name into structured fieldErrors', () => {
    mocks.validateConfig.mockReturnValue([
      '配置名称是必需的',
      'WebDAV URL是必需的',
      '用户名是必需的',
      '密码是必需的',
      '路径必须以 / 开头',
    ]);
    const { result } = renderHook(() => useWebDAVActions());

    let res!: ReturnType<typeof result.current.save>;
    act(() => {
      res = result.current.save(
        { name: '   ', url: '', username: '', password: '', path: 'invalid' },
        null,
      );
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.fieldErrors.name).toBeTruthy();
      expect(res.fieldErrors.url).toBeTruthy();
      expect(res.fieldErrors.username).toBeTruthy();
      expect(res.fieldErrors.password).toBeTruthy();
      expect(res.fieldErrors.path).toBeTruthy();
    }
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it('auto-activates the first saved WebDAV config when activeWebDAVConfig is empty, and keeps existing active config otherwise', () => {
    mocks.validateConfig.mockReturnValue([]);
    const { result, rerender } = renderHook(() => useWebDAVActions());

    act(() => {
      const res = result.current.save(
        {
          name: '  Primary NAS  ',
          url: 'https://dav.example.com',
          username: 'alice',
          password: 'secret',
          path: '/backup',
        },
        null,
      );
      expect(res.ok).toBe(true);
    });

    expect(storeState.addWebDAVConfig).toHaveBeenCalledTimes(1);
    const createdConfig = storeState.addWebDAVConfig.mock.calls[0][0];
    expect(createdConfig.name).toBe('Primary NAS');
    expect(storeState.setActiveWebDAVConfig).toHaveBeenCalledWith(createdConfig.id);

    // When an active config already exists, adding another does not override it
    vi.clearAllMocks();
    storeState.activeWebDAVConfig = 'existing-id';
    rerender();
    act(() => {
      result.current.save(
        {
          name: 'Secondary NAS',
          url: 'https://dav2.example.com',
          username: 'bob',
          password: 'secret',
          path: '/backup',
        },
        null,
      );
    });
    expect(storeState.addWebDAVConfig).toHaveBeenCalledTimes(1);
    expect(storeState.setActiveWebDAVConfig).not.toHaveBeenCalled();

    // A non-first add without an active config still must not steal activation.
    vi.clearAllMocks();
    storeState.activeWebDAVConfig = null;
    storeState.webdavConfigs = [{ id: 'first-id', name: 'Primary NAS' }];
    rerender();
    act(() => {
      result.current.save(
        {
          name: 'Second NAS',
          url: 'https://dav3.example.com',
          username: 'carol',
          password: 'secret',
          path: '/backup',
        },
        null,
      );
    });
    expect(storeState.addWebDAVConfig).toHaveBeenCalledTimes(1);
    expect(storeState.setActiveWebDAVConfig).not.toHaveBeenCalled();
  });

  it('tests draft connection without requiring configuration name and surfaces validation errors', async () => {
    mocks.validateConfig.mockReturnValueOnce([]);
    const { result } = renderHook(() => useWebDAVActions());

    let draftResult!: Awaited<ReturnType<typeof result.current.testDraft>>;
    await act(async () => {
      draftResult = await result.current.testDraft({
        name: '',
        url: 'https://dav.example.com',
        username: 'alice',
        password: 'secret',
        path: '/backup',
      });
    });

    expect(mocks.validateConfig).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://dav.example.com' }),
      { requireName: false },
    );
    expect(mocks.testConnection).toHaveBeenCalledTimes(1);
    expect(draftResult).toEqual({ ok: true });
    expect(result.current.testingForm).toBe(false);

    // Validation failure returns fieldErrors without calling testConnection
    mocks.validateConfig.mockReturnValueOnce(['WebDAV URL是必需的']);
    await act(async () => {
      draftResult = await result.current.testDraft({
        name: '',
        url: '',
        username: 'alice',
        password: 'secret',
        path: '/backup',
      });
    });
    expect(draftResult.ok).toBe(false);
    if (!draftResult.ok) {
      expect(draftResult.fieldErrors.url).toBeTruthy();
    }

    // Connection failure returns ok:false instead of reporting success
    mocks.validateConfig.mockReturnValueOnce([]);
    mocks.testConnection.mockResolvedValueOnce(false);
    await act(async () => {
      draftResult = await result.current.testDraft({
        name: '',
        url: 'https://dav.example.com',
        username: 'alice',
        password: 'secret',
        path: '/backup',
      });
    });
    expect(draftResult.ok).toBe(false);
    expect(result.current.testingForm).toBe(false);
  });
});

import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useWebDAVActions } from './useWebDAVActions';
import { useAppStore } from '../../../store/useAppStore';

const mocks = vi.hoisted(() => ({
  useAppStore: vi.fn(),
  toast: vi.fn(),
  validateConfig: vi.fn(),
}));

vi.mock('../../../store/useAppStore', () => ({ useAppStore: mocks.useAppStore }));
vi.mock('../../../hooks/useDialog', () => ({ useDialog: () => ({ toast: mocks.toast }) }));
vi.mock('../../../services/webdavService', () => ({
  WebDAVService: class {
    static validateConfig = mocks.validateConfig;
  },
}));

const storeState = {
  language: 'zh',
  webdavConfigs: [],
  addWebDAVConfig: vi.fn(),
  updateWebDAVConfig: vi.fn(),
};
const mockUseAppStore = vi.mocked(useAppStore);

describe('useWebDAVActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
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

  it('maps multiple WebDAVService.validateConfig errors into structured fieldErrors', () => {
    mocks.validateConfig.mockReturnValue([
      'WebDAV URL是必需的',
      '用户名是必需的',
      '密码是必需的',
      '路径必须以 / 开头',
    ]);
    const { result } = renderHook(() => useWebDAVActions());

    let res!: ReturnType<typeof result.current.save>;
    act(() => {
      res = result.current.save(
        { name: 'Test', url: '', username: '', password: '', path: 'invalid' },
        null,
      );
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.fieldErrors.url).toBeTruthy();
      expect(res.fieldErrors.username).toBeTruthy();
      expect(res.fieldErrors.password).toBeTruthy();
      expect(res.fieldErrors.path).toBeTruthy();
    }
    expect(mocks.toast).not.toHaveBeenCalled();
  });
});

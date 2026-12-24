import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../../store/useAppStore';
import { useBackendSettingsActions } from './useBackendSettingsActions';

const mocks = vi.hoisted(() => ({
  backendInit: vi.fn(),
  backendCheckHealth: vi.fn(),
  backendVerifyAuth: vi.fn(),
  backendVerifyAuthDetails: vi.fn(),
  backendRememberActiveUrl: vi.fn(),
  setBackendApiSecret: vi.fn(),
  toast: vi.fn(),
  confirm: vi.fn(),
  syncLocalGitHubTokenToBackend: vi.fn(),
  tryRestoreAuthFromBackend: vi.fn(),
  useAppStore: Object.assign(vi.fn(), { setState: vi.fn() }),
}));

vi.mock('../../../store/useAppStore', () => ({ useAppStore: mocks.useAppStore }));
vi.mock('../../../services/backendAdapter', () => ({
  backend: {
    configuredUrl: 'https://stored.example/api',
    backendUrl: 'https://stored.example/api',
    isAvailable: false,
    init: mocks.backendInit,
    checkHealth: mocks.backendCheckHealth,
    verifyAuth: mocks.backendVerifyAuth,
    verifyAuthDetails: mocks.backendVerifyAuthDetails,
    rememberActiveUrl: mocks.backendRememberActiveUrl,
  },
}));
vi.mock('../../../services/autoSync', () => ({
  syncLocalGitHubTokenToBackend: mocks.syncLocalGitHubTokenToBackend,
  tryRestoreAuthFromBackend: mocks.tryRestoreAuthFromBackend,
}));
vi.mock('../../../hooks/useDialog', () => ({
  useDialog: () => ({ toast: mocks.toast, confirm: mocks.confirm }),
}));

const storeState = {
  language: 'zh',
  repositories: [],
  releases: [],
  aiConfigs: [],
  webdavConfigs: [],
  activeAIConfig: null,
  activeWebDAVConfig: null,
  hiddenDefaultCategoryIds: [] as string[],
  categoryOrder: [] as string[],
  customCategories: [],
  assetFilters: [],
  defaultCategoryOverrides: {},
  collapsedSidebarCategoryCount: 0,
  backendApiSecret: null as string | null,
  setBackendApiSecret: mocks.setBackendApiSecret,
  setRepositories: vi.fn(),
  setReleases: vi.fn(),
  setAIConfigs: vi.fn(),
  setWebDAVConfigs: vi.fn(),
  showDefaultCategory: vi.fn(),
  hideDefaultCategory: vi.fn(),
};

const mockUseAppStore = vi.mocked(useAppStore);

describe('useBackendSettingsActions 后端地址配置', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeState.backendApiSecret = null;
    mocks.backendInit.mockResolvedValue(undefined);
    mocks.backendCheckHealth.mockResolvedValue({
      version: '1.0.0',
      timestamp: '2026-09-05T00:00:00Z',
    });
    mocks.backendVerifyAuth.mockResolvedValue(true);
    mocks.backendVerifyAuthDetails.mockImplementation(async () => ({
      ok: await mocks.backendVerifyAuth(),
    }));
    mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
      selector ? selector(storeState) : storeState) as never);
  });

  const render = () => renderHook(() => useBackendSettingsActions());

  it('urlInput 预填记住的后端地址并自动去掉 /api', () => {
    const { result } = render();
    expect(result.current.urlInput).toBe('https://stored.example');
  });

  it('无效地址返回字段错误且不弹窗提示，不向该地址发起探测也不提交密钥', async () => {
    const { result } = render();
    act(() => result.current.setUrlInput('http://127.example.com'));

    let res!: Awaited<ReturnType<typeof result.current.testConnection>>;
    await act(async () => {
      res = await result.current.testConnection();
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.fieldErrors?.url).toContain('后端地址无效');
    }
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(mocks.backendInit.mock.calls.every((call) => call[0] === undefined)).toBe(true);
    expect(mocks.setBackendApiSecret).not.toHaveBeenCalled();
  });

  it('有效地址按输入探测，成功后记住并提示连接成功', async () => {
    const { result } = render();
    act(() => {
      result.current.setUrlInput('https://new.example.com');
      result.current.setSecretInput('secret-1');
    });

    await act(async () => {
      await result.current.testConnection();
    });

    expect(mocks.backendInit).toHaveBeenCalledWith('https://new.example.com');
    expect(mocks.setBackendApiSecret).toHaveBeenCalledWith('secret-1');
    expect(mocks.backendVerifyAuth).toHaveBeenCalledOnce();
    expect(mocks.backendRememberActiveUrl).toHaveBeenCalledOnce();
    expect(mocks.toast).toHaveBeenCalledWith('后端连接成功！', 'success');
  });

  it('认证失败时恢复先前的后端连接与原密钥且不记住候选地址', async () => {
    storeState.backendApiSecret = 'existing-secret';
    const { result } = render();
    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      result.current.setUrlInput('https://new.example.com');
      result.current.setSecretInput('wrong-key');
    });
    mocks.backendVerifyAuth.mockResolvedValue(false);

    let res!: Awaited<ReturnType<typeof result.current.testConnection>>;
    await act(async () => {
      res = await result.current.testConnection();
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.fieldErrors?.secret).toContain('API 密钥校验失败');
    }
    expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('API 密钥校验失败'), 'error');
    expect(mocks.setBackendApiSecret).toHaveBeenNthCalledWith(1, 'wrong-key');
    expect(mocks.setBackendApiSecret).toHaveBeenLastCalledWith('existing-secret');
    expect(mocks.backendInit).toHaveBeenLastCalledWith('https://stored.example/api');
    expect(mocks.backendRememberActiveUrl).not.toHaveBeenCalled();
    expect(result.current.status).toBe('connected');
    expect(result.current.health?.version).toBe('1.0.0');
  });

  it('后端不可达时不修改原密钥并恢复原有地址与连接状态', async () => {
    storeState.backendApiSecret = 'existing-secret';
    const { result } = render();
    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      result.current.setUrlInput('https://down.example.com');
      result.current.setSecretInput('new-secret');
    });
    mocks.backendCheckHealth.mockResolvedValueOnce(null);

    let res!: Awaited<ReturnType<typeof result.current.testConnection>>;
    await act(async () => {
      res = await result.current.testConnection();
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.fieldErrors?.url).toContain('无法连接到后端服务器');
    }
    expect(mocks.setBackendApiSecret).not.toHaveBeenCalled();
    expect(mocks.backendVerifyAuth).not.toHaveBeenCalled();
    expect(mocks.backendInit).toHaveBeenLastCalledWith('https://stored.example/api');
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.stringContaining('无法连接到后端服务器'),
      'error',
    );
    expect(result.current.status).toBe('connected');
  });

  it('密钥留空时仍执行鉴权校验，未通过时回滚原密钥并提示缺少密钥', async () => {
    storeState.backendApiSecret = 'existing-secret';
    const { result } = render();
    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      result.current.setSecretInput('');
    });
    mocks.backendVerifyAuth.mockResolvedValue(false);

    let res!: Awaited<ReturnType<typeof result.current.testConnection>>;
    await act(async () => {
      res = await result.current.testConnection();
    });

    expect(mocks.backendVerifyAuth).toHaveBeenCalledOnce();
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.fieldErrors?.secret).toContain('data/.api-secret');
      expect(res.fieldErrors?.secret).toContain('后端服务需要访问密钥');
    }
    expect(mocks.setBackendApiSecret).toHaveBeenNthCalledWith(1, null);
    expect(mocks.setBackendApiSecret).toHaveBeenLastCalledWith('existing-secret');
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.stringContaining('后端服务需要访问密钥'),
      'error',
    );
  });

  it('后端鉴权探测遇到瞬态服务错误时不归咎于 API 密钥', async () => {
    storeState.backendApiSecret = 'existing-secret';
    const { result } = render();
    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      result.current.setUrlInput('https://new.example.com');
      result.current.setSecretInput('candidate');
    });
    mocks.backendVerifyAuthDetails.mockResolvedValueOnce({
      ok: false,
      code: 'BACKEND_UNAVAILABLE',
    });

    let res!: Awaited<ReturnType<typeof result.current.testConnection>>;
    await act(async () => {
      res = await result.current.testConnection();
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.fieldErrors?.url).toContain('无法连接到后端服务器');
      expect(res.fieldErrors?.secret).toBeUndefined();
    }
    expect(mocks.setBackendApiSecret).toHaveBeenLastCalledWith('existing-secret');
    expect(mocks.backendInit).toHaveBeenLastCalledWith('https://stored.example/api');
    expect(mocks.backendRememberActiveUrl).not.toHaveBeenCalled();
  });

  it('按原样提交带首尾空白的 API 密钥', async () => {
    const { result } = render();
    act(() => {
      result.current.setUrlInput('https://new.example.com');
      result.current.setSecretInput('  spaced-secret  ');
    });

    let res!: Awaited<ReturnType<typeof result.current.testConnection>>;
    await act(async () => {
      res = await result.current.testConnection();
    });

    expect(res.ok).toBe(true);
    expect(mocks.setBackendApiSecret).toHaveBeenCalledWith('  spaced-secret  ');
    expect(mocks.backendVerifyAuth).toHaveBeenCalledOnce();
  });

  it('verifyAuth 抛出 AUTH_NOT_CONFIGURED 时区分缺失密钥并回滚原密钥', async () => {
    storeState.backendApiSecret = 'existing-secret';
    const { result } = render();
    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      result.current.setSecretInput('candidate');
    });
    const authErr = Object.assign(new Error('missing'), { code: 'AUTH_NOT_CONFIGURED' });
    mocks.backendVerifyAuth.mockRejectedValueOnce(authErr);

    let res!: Awaited<ReturnType<typeof result.current.testConnection>>;
    await act(async () => {
      res = await result.current.testConnection();
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.fieldErrors?.secret).toContain('后端服务需要访问密钥');
    }
    expect(mocks.setBackendApiSecret).toHaveBeenLastCalledWith('existing-secret');
  });

  it('地址留空时保持自动探测（不指定 preferredUrl）', async () => {
    const { result } = render();
    act(() => result.current.setUrlInput('  '));

    await act(async () => {
      await result.current.testConnection();
    });

    expect(mocks.backendInit.mock.calls.every((call) => call[0] === undefined)).toBe(true);
    expect(mocks.toast).toHaveBeenCalledWith('后端连接成功！', 'success');
  });
});

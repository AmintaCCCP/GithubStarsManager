import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../../store/useAppStore';
import {
  readPendingBackendSecret,
  readSessionBackendSecret,
  writePendingBackendSecret,
} from '../../../store/persistence/authStorage';
import { useBackendSettingsActions } from './useBackendSettingsActions';

const mocks = vi.hoisted(() => ({
  backendInit: vi.fn(),
  backendUrl: 'https://stored.example/api' as string | null,
  backendCheckHealth: vi.fn(),
  backendVerifyAuth: vi.fn(),
  backendVerifyAuthDetails: vi.fn(),
  backendRememberActiveUrl: vi.fn(),
  backendSaveConfiguredUrl: vi.fn(),
  backendProbeConnection: undefined as
    | ((
        url: string | undefined,
        secret: string,
        options?: { allowAutoDetect?: boolean },
      ) => Promise<
        | { ok: true; url: string; health: { status: string; version: string; timestamp: string } }
        | { ok: false; code: 'BACKEND_UNAVAILABLE' | 'AUTH_NOT_CONFIGURED' | 'UNAUTHORIZED' }
      >)
    | undefined,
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
    get backendUrl() {
      return mocks.backendUrl;
    },
    isAvailable: false,
    init: mocks.backendInit,
    checkHealth: mocks.backendCheckHealth,
    verifyAuth: mocks.backendVerifyAuth,
    verifyAuthDetails: mocks.backendVerifyAuthDetails,
    rememberActiveUrl: mocks.backendRememberActiveUrl,
    saveConfiguredUrl: mocks.backendSaveConfiguredUrl,
    get probeConnection() {
      return mocks.backendProbeConnection;
    },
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
  user: null as { login: string } | null,
  githubToken: null as string | null,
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
    window.sessionStorage.clear();
    window.localStorage.clear();
    storeState.backendApiSecret = null;
    storeState.user = null;
    storeState.githubToken = null;
    mocks.backendProbeConnection = undefined;
    mocks.backendUrl = 'https://stored.example/api';
    mocks.backendInit.mockReset();
    mocks.backendInit.mockImplementation(async (url?: string) => {
      if (url) mocks.backendUrl = url.endsWith('/api') ? url : `${url}/api`;
    });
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

  it('有效地址按输入探测，成功后提示连接成功且不持久化（只读探测）', async () => {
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
    expect(mocks.setBackendApiSecret).toHaveBeenLastCalledWith(null);
    expect(mocks.backendVerifyAuth).toHaveBeenCalledOnce();
    expect(mocks.backendRememberActiveUrl).not.toHaveBeenCalled();
    expect(result.current.hasUnsavedChanges).toBe(true);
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

    expect(mocks.backendInit).toHaveBeenCalledWith(undefined, { allowAutoDetect: true });
    expect(mocks.backendInit).toHaveBeenLastCalledWith('https://stored.example/api');
    expect(mocks.toast).toHaveBeenCalledWith('后端连接成功！', 'success');
  });

  it('probeConnection 成功时更新本地状态与健康信息且不触发回退鉴权', async () => {
    mocks.backendCheckHealth.mockResolvedValueOnce(null);
    mocks.backendProbeConnection = vi.fn().mockResolvedValue({
      ok: true,
      url: 'https://new.example.com/api',
      health: { status: 'ok', version: '2.3.4', timestamp: '2026-01-01T00:00:00Z' },
    });
    const { result } = render();
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.status).toBe('disconnected');

    act(() => {
      result.current.setUrlInput('https://new.example.com');
      result.current.setSecretInput('secret');
    });

    let res!: Awaited<ReturnType<typeof result.current.testConnection>>;
    await act(async () => {
      res = await result.current.testConnection();
    });

    expect(res).toEqual({ ok: true });
    expect(mocks.backendProbeConnection).toHaveBeenCalledWith('https://new.example.com', 'secret', {
      allowAutoDetect: false,
    });
    expect(mocks.backendVerifyAuth).not.toHaveBeenCalled();
    expect(mocks.setBackendApiSecret).not.toHaveBeenCalled();
    expect(result.current.status).toBe('connected');
    expect(result.current.health).toEqual({
      version: '2.3.4',
      timestamp: '2026-01-01T00:00:00Z',
    });
  });

  it('probeConnection 鉴权失败时提示密钥错误且不改写连接状态', async () => {
    mocks.backendCheckHealth.mockResolvedValueOnce(null);
    mocks.backendProbeConnection = vi.fn().mockResolvedValue({ ok: false, code: 'UNAUTHORIZED' });
    const { result } = render();
    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      result.current.setUrlInput('https://new.example.com');
      result.current.setSecretInput('wrong-secret');
    });

    let res!: Awaited<ReturnType<typeof result.current.testConnection>>;
    await act(async () => {
      res = await result.current.testConnection();
    });

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.fieldErrors?.secret).toBeTruthy();
    expect(mocks.backendVerifyAuth).not.toHaveBeenCalled();
    expect(mocks.setBackendApiSecret).not.toHaveBeenCalled();
    expect(result.current.status).toBe('disconnected');
    expect(result.current.health).toBeNull();
  });

  it('saveSettings 通过 probeConnection 校验成功后才提交运行时后端地址', async () => {
    mocks.backendCheckHealth.mockResolvedValueOnce(null);
    mocks.backendProbeConnection = vi.fn().mockResolvedValue({
      ok: true,
      url: 'https://new.example.com/api',
      health: { status: 'ok', version: '1.2.3', timestamp: '2026-02-01T00:00:00Z' },
    });
    const { result } = render();
    await act(async () => {
      await Promise.resolve();
    });
    mocks.backendInit.mockClear();

    act(() => {
      result.current.setUrlInput('https://new.example.com');
      result.current.setSecretInput('secret');
    });

    let res!: Awaited<ReturnType<typeof result.current.saveSettings>>;
    await act(async () => {
      res = await result.current.saveSettings();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(res).toEqual({ ok: true });
    expect(mocks.backendSaveConfiguredUrl).toHaveBeenCalledWith('https://new.example.com');
    expect(mocks.backendProbeConnection).toHaveBeenCalledWith('https://new.example.com', 'secret', {
      allowAutoDetect: false,
    });
    expect(mocks.backendInit).toHaveBeenCalledTimes(1);
    expect(mocks.backendInit).toHaveBeenCalledWith('https://new.example.com');
    expect(mocks.backendVerifyAuth).not.toHaveBeenCalled();
    expect(mocks.setBackendApiSecret).toHaveBeenCalledWith('secret');
    expect(mocks.setBackendApiSecret.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.backendInit.mock.invocationCallOrder[0],
    );
    expect(mocks.toast).toHaveBeenCalledWith('后端设置已保存', 'success');
    expect(mocks.tryRestoreAuthFromBackend).toHaveBeenCalledOnce();
    expect(mocks.syncLocalGitHubTokenToBackend).toHaveBeenCalledOnce();
    expect(result.current.status).toBe('connected');
    expect(result.current.health).toEqual({
      version: '1.2.3',
      timestamp: '2026-02-01T00:00:00Z',
    });
    expect(result.current.savedOfflineNotice).toBe(false);
  });

  it('saveSettings 探测鉴权失败时不把运行时后端切到未授权地址，且不提交候选密钥', async () => {
    storeState.backendApiSecret = 'existing-secret';
    mocks.backendCheckHealth.mockResolvedValueOnce(null);
    mocks.backendProbeConnection = vi.fn().mockResolvedValue({ ok: false, code: 'UNAUTHORIZED' });
    const { result } = render();
    await act(async () => {
      await Promise.resolve();
    });
    mocks.backendInit.mockClear();

    act(() => {
      result.current.setUrlInput('https://bad.example.com');
      result.current.setSecretInput('wrong');
    });

    let res!: Awaited<ReturnType<typeof result.current.saveSettings>>;
    await act(async () => {
      res = await result.current.saveSettings();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.fieldErrors?.secret).toContain('API 密钥校验失败');
    }
    expect(mocks.backendSaveConfiguredUrl).not.toHaveBeenCalled();
    expect(mocks.backendInit).not.toHaveBeenCalled();
    expect(mocks.backendVerifyAuth).not.toHaveBeenCalled();
    expect(mocks.setBackendApiSecret).not.toHaveBeenCalledWith('wrong');
    expect(mocks.setBackendApiSecret).toHaveBeenLastCalledWith('existing-secret');
    expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('API 密钥校验失败'), 'error');
    expect(mocks.tryRestoreAuthFromBackend).not.toHaveBeenCalled();
    expect(mocks.syncLocalGitHubTokenToBackend).not.toHaveBeenCalled();
    expect(result.current.status).toBe('auth_failed');
    expect(result.current.health).toBeNull();
    expect(result.current.savedOfflineNotice).toBe(false);
    expect(result.current.authError).toContain('API 密钥校验失败');
    expect(readPendingBackendSecret()).toBeNull();
  });

  it('saveSettings 探测 AUTH_NOT_CONFIGURED 时中止事务、恢复原密钥并提示错误', async () => {
    storeState.backendApiSecret = 'existing-secret';
    mocks.backendCheckHealth.mockResolvedValueOnce(null);
    mocks.backendProbeConnection = vi.fn().mockResolvedValue({
      ok: false,
      code: 'AUTH_NOT_CONFIGURED',
    });
    const { result } = render();
    await act(async () => {
      await Promise.resolve();
    });
    mocks.backendInit.mockClear();

    act(() => {
      result.current.setUrlInput('https://new.example.com');
      result.current.setSecretInput('wrong');
    });

    let res!: Awaited<ReturnType<typeof result.current.saveSettings>>;
    await act(async () => {
      res = await result.current.saveSettings();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.fieldErrors?.secret).toContain('访问密钥');
    }
    expect(mocks.backendSaveConfiguredUrl).not.toHaveBeenCalled();
    expect(mocks.backendInit).not.toHaveBeenCalled();
    expect(mocks.setBackendApiSecret).not.toHaveBeenCalledWith('wrong');
    expect(mocks.setBackendApiSecret).toHaveBeenLastCalledWith('existing-secret');
    expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('访问密钥'), 'error');
    expect(result.current.status).toBe('auth_failed');
    expect(result.current.health).toBeNull();
    expect(result.current.savedOfflineNotice).toBe(false);
    expect(result.current.authError).toContain('访问密钥');
  });

  it('saveSettings 离线保存时把候选密钥写入会话存储与待生效槽、置为 disconnected 并提示离线保存', async () => {
    storeState.backendApiSecret = 'existing-secret';
    mocks.backendCheckHealth.mockResolvedValueOnce(null);
    mocks.backendProbeConnection = vi.fn().mockResolvedValue({
      ok: false,
      code: 'BACKEND_UNAVAILABLE',
    });
    const { result } = render();
    await act(async () => {
      await Promise.resolve();
    });
    mocks.backendInit.mockClear();

    act(() => {
      result.current.setUrlInput('https://offline.example.com');
      result.current.setSecretInput('offline-secret');
    });

    await act(async () => {
      await result.current.saveSettings();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.backendInit).not.toHaveBeenCalled();
    expect(mocks.setBackendApiSecret).not.toHaveBeenCalled();
    expect(readSessionBackendSecret()).toBe('offline-secret');
    expect(readPendingBackendSecret()).toBe('offline-secret');
    expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'info');
    expect(result.current.status).toBe('disconnected');
    expect(result.current.health).toBeNull();
    expect(result.current.savedOfflineNotice).toBe(true);
    expect(result.current.authError).toBeNull();
    expect(result.current.hasUnsavedChanges).toBe(false);
  });

  it('saveSettings 无 probeConnection 的兜底路径鉴权失败时中止提交、恢复原密钥与运行时地址', async () => {
    storeState.backendApiSecret = 'existing-secret';
    mocks.backendCheckHealth.mockResolvedValueOnce(null);
    mocks.backendVerifyAuth.mockResolvedValueOnce(false);
    const { result } = render();
    await act(async () => {
      await Promise.resolve();
    });
    mocks.backendInit.mockClear();

    act(() => {
      result.current.setUrlInput('https://bad.example.com');
      result.current.setSecretInput('wrong');
    });

    let res!: Awaited<ReturnType<typeof result.current.saveSettings>>;
    await act(async () => {
      res = await result.current.saveSettings();
    });
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(res.ok).toBe(false);
    expect(mocks.backendSaveConfiguredUrl).not.toHaveBeenCalled();
    expect(mocks.backendInit).toHaveBeenLastCalledWith('https://stored.example/api');
    expect(mocks.setBackendApiSecret).toHaveBeenCalledWith('wrong');
    expect(mocks.setBackendApiSecret).toHaveBeenLastCalledWith('existing-secret');
    expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('API 密钥校验失败'), 'error');
    expect(result.current.status).toBe('auth_failed');
    expect(result.current.savedOfflineNotice).toBe(false);
    expect(result.current.authError).toContain('API 密钥校验失败');
  });

  it('saveSettings 探测异常时恢复原密钥与原地址并提示离线保存', async () => {
    storeState.backendApiSecret = 'existing-secret';
    mocks.backendCheckHealth.mockResolvedValueOnce(null);
    mocks.backendProbeConnection = vi.fn().mockRejectedValue(new Error('boom'));
    const { result } = render();
    await act(async () => {
      await Promise.resolve();
    });
    mocks.backendInit.mockClear();

    act(() => {
      result.current.setUrlInput('https://new.example.com');
      result.current.setSecretInput('wrong');
    });

    await act(async () => {
      await result.current.saveSettings();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.backendInit).not.toHaveBeenCalledWith('https://new.example.com');
    expect(mocks.backendInit).toHaveBeenLastCalledWith('https://stored.example/api');
    expect(mocks.setBackendApiSecret).not.toHaveBeenCalledWith('wrong');
    expect(mocks.setBackendApiSecret).toHaveBeenLastCalledWith('existing-secret');
    expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'info');
    expect(result.current.status).toBe('disconnected');
    expect(result.current.savedOfflineNotice).toBe(true);
  });

  it('清空后端地址保存时同时解绑 API 密钥', async () => {
    storeState.backendApiSecret = 'existing-secret';
    const { result } = render();
    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      result.current.setUrlInput('');
      result.current.setSecretInput('');
    });

    await act(async () => {
      await result.current.saveSettings();
    });

    expect(mocks.backendSaveConfiguredUrl).toHaveBeenCalledWith(null);
    expect(mocks.setBackendApiSecret).toHaveBeenLastCalledWith(null);
    expect(result.current.status).toBe('disconnected');
    expect(result.current.health).toBeNull();
    expect(result.current.savedOfflineNotice).toBe(false);
  });

  it('已登录会话存在时保存成功后不触发后端会话恢复', async () => {
    storeState.user = { login: 'octo' };
    storeState.githubToken = 'ghp_existing';
    mocks.backendCheckHealth.mockResolvedValueOnce(null);
    mocks.backendProbeConnection = vi.fn().mockResolvedValue({
      ok: true,
      url: 'https://new.example.com/api',
      health: { status: 'ok', version: '1.2.3', timestamp: '2026-02-01T00:00:00Z' },
    });
    const { result } = render();
    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      result.current.setUrlInput('https://new.example.com');
      result.current.setSecretInput('secret');
    });

    await act(async () => {
      await result.current.saveSettings();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.tryRestoreAuthFromBackend).not.toHaveBeenCalled();
    expect(mocks.syncLocalGitHubTokenToBackend).toHaveBeenCalledOnce();
  });

  it('saveSettings 成功探测后清空待生效密钥槽', async () => {
    writePendingBackendSecret('stale-pending');
    mocks.backendProbeConnection = vi.fn().mockResolvedValue({
      ok: true,
      url: 'https://new.example.com/api',
      health: { status: 'ok', version: '1.2.3', timestamp: '2026-02-01T00:00:00Z' },
    });
    const { result } = render();
    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      result.current.setUrlInput('https://new.example.com');
      result.current.setSecretInput('secret');
    });
    await act(async () => {
      await result.current.saveSettings();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(readPendingBackendSecret()).toBeNull();
    expect(result.current.savedOfflineNotice).toBe(false);
  });

  it('saveSettings 无 probeConnection 的兜底离线路径恢复运行时地址与状态并保存待生效密钥', async () => {
    storeState.backendApiSecret = 'existing-secret';
    const { result } = render();
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.status).toBe('connected');
    mocks.backendCheckHealth.mockResolvedValueOnce(null);
    mocks.backendInit.mockClear();

    act(() => {
      result.current.setUrlInput('https://down.example.com');
      result.current.setSecretInput('pending-secret');
    });
    await act(async () => {
      await result.current.saveSettings();
    });
    for (let i = 0; i < 4; i++) {
      await act(async () => {
        await Promise.resolve();
      });
    }

    expect(mocks.backendInit).toHaveBeenLastCalledWith('https://stored.example/api');
    expect(mocks.backendUrl).toBe('https://stored.example/api');
    expect(mocks.setBackendApiSecret).not.toHaveBeenCalledWith('pending-secret');
    expect(mocks.setBackendApiSecret).toHaveBeenLastCalledWith('existing-secret');
    expect(result.current.status).toBe('disconnected');
    expect(result.current.health).toBeNull();
    expect(readPendingBackendSecret()).toBe('pending-secret');
    expect(result.current.savedOfflineNotice).toBe(true);
    expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'info');
  });

  it('saveSettings 探测成功但 backend.init 未提交地址时置为 disconnected 并把候选保留为待生效', async () => {
    storeState.backendApiSecret = 'existing-secret';
    mocks.backendProbeConnection = vi.fn().mockResolvedValue({
      ok: true,
      url: 'https://new.example.com/api',
      health: { status: 'ok', version: '1.2.3', timestamp: '2026-02-01T00:00:00Z' },
    });
    const { result } = render();
    await act(async () => {
      await Promise.resolve();
    });
    mocks.backendInit.mockClear();
    mocks.syncLocalGitHubTokenToBackend.mockClear();
    mocks.tryRestoreAuthFromBackend.mockClear();
    mocks.backendInit.mockImplementationOnce(async () => {
      mocks.backendUrl = null;
    });

    act(() => {
      result.current.setUrlInput('https://new.example.com');
      result.current.setSecretInput('fresh-secret');
    });
    await act(async () => {
      await result.current.saveSettings();
    });
    for (let i = 0; i < 4; i++) {
      await act(async () => {
        await Promise.resolve();
      });
    }

    expect(mocks.backendInit).toHaveBeenCalledWith('https://new.example.com');
    expect(mocks.backendInit).toHaveBeenLastCalledWith('https://stored.example/api');
    expect(mocks.setBackendApiSecret).toHaveBeenLastCalledWith('existing-secret');
    expect(result.current.status).toBe('disconnected');
    expect(result.current.health).toBeNull();
    expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'info');
    expect(mocks.syncLocalGitHubTokenToBackend).not.toHaveBeenCalled();
    expect(readPendingBackendSecret()).toBe('fresh-secret');
    expect(result.current.savedOfflineNotice).toBe(true);
  });

  it('discardDrafts 在 auth_failed 状态下放弃草稿后会重新探测已保存服务端状态', async () => {
    storeState.backendApiSecret = 'existing-secret';
    mocks.backendProbeConnection = vi.fn().mockResolvedValue({ ok: false, code: 'UNAUTHORIZED' });
    const { result } = render();
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.status).toBe('connected');

    act(() => {
      result.current.setSecretInput('wrong-secret');
    });
    await act(async () => {
      await result.current.saveSettings();
    });
    expect(result.current.status).toBe('auth_failed');

    await act(async () => {
      result.current.discardDrafts();
      await Promise.resolve();
    });
    expect(result.current.authError).toBeNull();
    expect(result.current.status).toBe('connected');
    expect(mocks.backendInit).toHaveBeenLastCalledWith('https://stored.example');
  });

  it('挂载时的连接检查滞后返回时不会覆盖鉴权失败状态', async () => {
    storeState.backendApiSecret = 'existing-secret';
    let resolveHealth!: (value: { version: string; timestamp: string }) => void;
    mocks.backendCheckHealth.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveHealth = resolve;
        }),
    );
    mocks.backendProbeConnection = vi.fn().mockResolvedValue({ ok: false, code: 'UNAUTHORIZED' });
    const { result } = render();
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.status).toBe('checking');

    act(() => {
      result.current.setUrlInput('https://bad.example.com');
      result.current.setSecretInput('wrong-secret');
    });
    await act(async () => {
      await result.current.saveSettings();
    });
    expect(result.current.status).toBe('auth_failed');

    await act(async () => {
      resolveHealth({ version: '1.0.0', timestamp: '2026-09-05T00:00:00Z' });
      await Promise.resolve();
    });
    expect(result.current.status).toBe('auth_failed');
    expect(result.current.health).toBeNull();
    expect(result.current.authError).toContain('API 密钥校验失败');
  });
});

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from './ui/tooltip';

const mocks = vi.hoisted(() => ({
  authenticateWithGitHub: vi.fn(),
  syncTokenToBackend: vi.fn(),
  restoreBackendSession: vi.fn(),
  setupBackendGitHubToken: vi.fn(),
  syncBackendData: vi.fn(),
  configuredBackendUrl: null as string | null,
  store: {
    setUser: vi.fn(),
    setGitHubToken: vi.fn(),
    setBackendApiSecret: vi.fn(),
    backendApiSecret: null as string | null,
    accountWorkspaces: {} as Record<string, unknown>,
    syncMode: 'stars' as 'stars' | 'stars-and-lists',
    setSyncMode: vi.fn(),
  },
}));

vi.mock('../features/lifecycle/hooks/useLoginActions', () => ({
  useLoginActions: () => ({
    authenticateWithGitHub: mocks.authenticateWithGitHub,
    syncTokenToBackend: mocks.syncTokenToBackend,
    configuredBackendUrl: mocks.configuredBackendUrl,
    restoreBackendSession: mocks.restoreBackendSession,
    setupBackendGitHubToken: mocks.setupBackendGitHubToken,
    syncBackendData: mocks.syncBackendData,
  }),
}));
vi.mock('../store/useAppStore', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      setUser: mocks.store.setUser,
      setGitHubToken: mocks.store.setGitHubToken,
      setBackendApiSecret: mocks.store.setBackendApiSecret,
      backendApiSecret: mocks.store.backendApiSecret,
      repositories: [],
      gists: [],
      starredGists: [],
      releases: [],
      forks: [],
      customCategories: [],
      categoryOrder: [],
      hiddenDefaultCategoryIds: [],
      defaultCategoryOverrides: {},
      categoryListIdMap: {},
      lastSync: null,
      accountWorkspaces: mocks.store.accountWorkspaces,
      language: 'zh',
      setLanguage: vi.fn(),
      theme: 'light',
      setTheme: vi.fn(),
      syncMode: mocks.store.syncMode,
      setSyncMode: mocks.store.setSyncMode,
    }),
}));

import { LoginScreen } from './LoginScreen';

const enterBackendMode = async () => {
  render(
    <TooltipProvider>
      <LoginScreen />
    </TooltipProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: /已有后端数据/ }));
  return {
    urlInput: await screen.findByLabelText('后端 URL'),
    apiKeyInput: screen.getByLabelText('API 密钥'),
  };
};

describe('LoginScreen token guidance', () => {
  beforeEach(() => {
    mocks.store.syncMode = 'stars';
    mocks.store.setSyncMode.mockReset();
  });

  it('keeps permission details collapsed by default, shows direct Classic token link, and allows selecting initial sync scope', () => {
    render(
      <TooltipProvider>
        <LoginScreen />
      </TooltipProvider>,
    );
    const directLink = screen.getByRole('link', { name: '在GitHub上创建token →' });
    expect(directLink).toHaveAttribute(
      'href',
      'https://github.com/settings/tokens/new?description=GithubStarsManager&scopes=public_repo,gist,user,notifications',
    );

    const disclosureBtn = screen.getByRole('button', { name: 'Token 权限与细粒度令牌说明' });
    expect(disclosureBtn).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('tab', { name: '经典 Token' })).not.toBeInTheDocument();

    const starsOnlyRadio = screen.getByRole('radio', { name: '仅星标仓库' });
    const starsAndListsRadio = screen.getByRole('radio', { name: '星标仓库与 Lists' });
    expect(starsOnlyRadio).toHaveAttribute('aria-checked', 'true');
    expect(starsAndListsRadio).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(starsAndListsRadio);
    expect(mocks.store.setSyncMode).toHaveBeenCalledWith('stars-and-lists');

    fireEvent.click(disclosureBtn);
    expect(disclosureBtn).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('tab', { name: '经典 Token' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByText('public_repo')).toBeVisible();

    fireEvent.click(screen.getByRole('tab', { name: '细粒度 Token' }));
    expect(screen.getByText('Starring')).toBeVisible();
  });

  it('shows compact limitation warning on fine-grained tab with expandable details and switch to classic', () => {
    render(
      <TooltipProvider>
        <LoginScreen />
      </TooltipProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Token 权限与细粒度令牌说明' }));
    fireEvent.click(screen.getByRole('tab', { name: '细粒度 Token' }));
    expect(screen.getByText('细粒度 Token 会限制 Star 操作与 Star 列表同步。')).toBeVisible();
    expect(screen.queryByText(/无法稳定跨组织\/他人仓库 Star 或取消 Star/)).not.toBeInTheDocument();

    const detailsBtn = screen.getByRole('button', { name: '详情' });
    expect(detailsBtn).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(detailsBtn);
    expect(detailsBtn).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/无法稳定跨组织\/他人仓库 Star 或取消 Star/)).toBeVisible();
    expect(screen.getByText(/不支持 Star 列表（Lists）双向同步/)).toBeVisible();

    const switchBtn = screen.getByRole('button', { name: /切换到经典 Token/ });
    fireEvent.click(switchBtn);

    expect(screen.getByRole('tab', { name: '经典 Token' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByText('public_repo')).toBeVisible();
  });

  it('supports WAI-ARIA ArrowLeft and ArrowRight keyboard navigation on token tabs', () => {
    render(
      <TooltipProvider>
        <LoginScreen />
      </TooltipProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Token 权限与细粒度令牌说明' }));
    const classicTab = screen.getByRole('tab', { name: '经典 Token' });
    const fineGrainedTab = screen.getByRole('tab', { name: '细粒度 Token' });

    classicTab.focus();
    fireEvent.keyDown(classicTab, { key: 'ArrowRight' });
    expect(fineGrainedTab).toHaveAttribute('aria-selected', 'true');
    expect(fineGrainedTab).toHaveFocus();

    fireEvent.keyDown(fineGrainedTab, { key: 'ArrowLeft' });
    expect(classicTab).toHaveAttribute('aria-selected', 'true');
    expect(classicTab).toHaveFocus();
  });

  it('adapts GitHub token creation link inside expanded permissions panel to the active mode', () => {
    render(
      <TooltipProvider>
        <LoginScreen />
      </TooltipProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Token 权限与细粒度令牌说明' }));
    const links = screen.getAllByRole('link', { name: '在GitHub上创建token →' });
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAttribute(
      'href',
      'https://github.com/settings/tokens/new?description=GithubStarsManager&scopes=public_repo,gist,user,notifications',
    );
    expect(links[1]).toHaveAttribute(
      'href',
      'https://github.com/settings/tokens/new?description=GithubStarsManager&scopes=public_repo,gist,user,notifications',
    );

    fireEvent.click(screen.getByRole('tab', { name: '细粒度 Token' }));
    expect(links[1]).toHaveAttribute(
      'href',
      'https://github.com/settings/personal-access-tokens/new',
    );
  });
});

describe('LoginScreen GitHub token sync and credential controls', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateWithGitHub.mockResolvedValue({ id: 42, login: 'octocat' });
    mocks.syncTokenToBackend.mockResolvedValue({ ok: true });
    mocks.syncBackendData.mockReset().mockResolvedValue(undefined);
    mocks.store.backendApiSecret = null;
    mocks.store.accountWorkspaces = {};
  });

  it('awaits syncTokenToBackend before committing setGitHubToken and setUser', async () => {
    let resolveSync!: (value: { ok: boolean }) => void;
    mocks.syncTokenToBackend.mockReturnValueOnce(
      new Promise<{ ok: boolean }>((resolve) => {
        resolveSync = resolve;
      }),
    );

    render(
      <TooltipProvider>
        <LoginScreen />
      </TooltipProvider>,
    );
    const tokenInput = screen.getByLabelText('GitHub 个人访问令牌');
    fireEvent.change(tokenInput, { target: { value: 'ghp_valid_token' } });
    fireEvent.click(screen.getByRole('button', { name: '连接到GitHub' }));

    await waitFor(() => expect(mocks.syncTokenToBackend).toHaveBeenCalledWith('ghp_valid_token'));
    expect(mocks.store.setGitHubToken).not.toHaveBeenCalled();
    expect(mocks.store.setUser).not.toHaveBeenCalled();

    resolveSync({ ok: true });
    await waitFor(() =>
      expect(mocks.store.setUser).toHaveBeenCalledWith({ id: 42, login: 'octocat' }),
    );
    expect(mocks.store.setGitHubToken).toHaveBeenCalledWith('ghp_valid_token');
  });

  it('keeps LoginScreen mounted on backend token sync failure and supports Retry sync', async () => {
    mocks.syncTokenToBackend
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce({ ok: true });

    render(
      <TooltipProvider>
        <LoginScreen />
      </TooltipProvider>,
    );
    const tokenInput = screen.getByLabelText('GitHub 个人访问令牌');
    fireEvent.change(tokenInput, { target: { value: 'ghp_valid_token' } });
    fireEvent.click(screen.getByRole('button', { name: '连接到GitHub' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '已登录，但 GitHub Token 未能保存到后端',
    );
    expect(mocks.store.setGitHubToken).not.toHaveBeenCalled();
    expect(mocks.store.setUser).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '重试同步' }));

    await waitFor(() =>
      expect(mocks.store.setUser).toHaveBeenCalledWith({ id: 42, login: 'octocat' }),
    );
    expect(mocks.syncTokenToBackend).toHaveBeenCalledTimes(2);
    expect(mocks.store.setGitHubToken).toHaveBeenCalledWith('ghp_valid_token');
  });

  it('allows Continue locally after backend token sync failure', async () => {
    mocks.syncTokenToBackend.mockResolvedValueOnce({ ok: false });

    render(
      <TooltipProvider>
        <LoginScreen />
      </TooltipProvider>,
    );
    const tokenInput = screen.getByLabelText('GitHub 个人访问令牌');
    fireEvent.change(tokenInput, { target: { value: 'ghp_valid_token' } });
    fireEvent.click(screen.getByRole('button', { name: '连接到GitHub' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '已登录，但 GitHub Token 未能保存到后端',
    );
    fireEvent.click(screen.getByRole('button', { name: '仅本地继续' }));

    expect(mocks.store.setGitHubToken).toHaveBeenCalledWith('ghp_valid_token');
    expect(mocks.store.setUser).toHaveBeenCalledWith({ id: 42, login: 'octocat' });
  });

  it('toggles credential visibility and resets to masked on mode switch and submit', async () => {
    render(
      <TooltipProvider>
        <LoginScreen />
      </TooltipProvider>,
    );
    const tokenInput = screen.getByLabelText('GitHub 个人访问令牌');
    const toggleBtn = screen.getByRole('button', { name: '显示凭据' });

    expect(tokenInput).toHaveAttribute('type', 'password');
    expect(toggleBtn).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(toggleBtn);
    expect(tokenInput).toHaveAttribute('type', 'text');
    expect(toggleBtn).toHaveAttribute('aria-pressed', 'true');
    expect(toggleBtn).toHaveAttribute('aria-label', '隐藏凭据');

    // Switching login mode resets visibility to masked
    fireEvent.click(screen.getByRole('button', { name: /已有后端数据/ }));
    const apiKeyInput = await screen.findByLabelText('API 密钥');
    expect(apiKeyInput).toHaveAttribute('type', 'password');
    expect(apiKeyInput).toHaveAttribute('placeholder', '输入您的后端 API 密钥');
    expect(screen.getByRole('button', { name: '显示凭据' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );

    // Submitting resets visibility to masked
    fireEvent.click(screen.getByRole('button', { name: /使用 GitHub Token 登录/ }));
    const ghInput = await screen.findByLabelText('GitHub 个人访问令牌');
    fireEvent.change(ghInput, { target: { value: 'ghp_valid_token' } });
    fireEvent.click(screen.getByRole('button', { name: '显示凭据' }));
    expect(ghInput).toHaveAttribute('type', 'text');

    mocks.syncTokenToBackend.mockResolvedValueOnce({ ok: false });
    fireEvent.click(screen.getByRole('button', { name: '连接到GitHub' }));
    await screen.findByRole('alert');
    expect(ghInput).toHaveAttribute('type', 'password');
  });
});

describe('LoginScreen 后端登录', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateWithGitHub.mockResolvedValue({ id: 1, login: 'octocat' });
    mocks.syncTokenToBackend.mockResolvedValue({ ok: true });
    mocks.syncBackendData.mockReset().mockResolvedValue(undefined);
    mocks.store.backendApiSecret = null;
    mocks.store.accountWorkspaces = {};
  });

  it('Ctrl/Cmd+V 不覆盖已有输入内容，交由浏览器原生粘贴处理', async () => {
    const { urlInput, apiKeyInput } = await enterBackendMode();

    fireEvent.change(urlInput, { target: { value: 'https://existing.example.com' } });
    fireEvent.change(apiKeyInput, { target: { value: 'existing-key' } });

    const ctrlVEvent = new KeyboardEvent('keydown', {
      key: 'v',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    urlInput.dispatchEvent(ctrlVEvent);
    const metaVEvent = new KeyboardEvent('keydown', {
      key: 'v',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    apiKeyInput.dispatchEvent(metaVEvent);

    expect(ctrlVEvent.defaultPrevented).toBe(false);
    expect(metaVEvent.defaultPrevented).toBe(false);
    expect(urlInput).toHaveValue('https://existing.example.com');
    expect(apiKeyInput).toHaveValue('existing-key');
  });

  it('拒绝远程 HTTP 后端地址，且不发起后端请求', async () => {
    const { urlInput, apiKeyInput } = await enterBackendMode();

    fireEvent.change(urlInput, { target: { value: 'http://backend.example.com' } });
    fireEvent.change(apiKeyInput, { target: { value: 'secret' } });
    fireEvent.click(screen.getByRole('button', { name: '连接并恢复数据' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('后端地址无效');
    expect(mocks.restoreBackendSession).not.toHaveBeenCalled();
  });

  it('后端保存的 GitHub Token 失效时引导到令牌配置步骤', async () => {
    mocks.restoreBackendSession.mockResolvedValue({ status: 'restored-token-invalid' });
    const { urlInput, apiKeyInput } = await enterBackendMode();

    fireEvent.change(urlInput, { target: { value: 'https://backend.example.com' } });
    fireEvent.change(apiKeyInput, { target: { value: 'secret' } });
    fireEvent.click(screen.getByRole('button', { name: '连接并恢复数据' }));

    expect(
      await screen.findByText('后端保存的 GitHub Token 无法使用，请重新配置'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('GitHub 个人访问令牌')).toHaveAttribute(
      'id',
      'backend-github-token',
    );
  });

  it('连接已有后端成功后先拉后端数据再登录', async () => {
    mocks.restoreBackendSession.mockResolvedValue({
      status: 'connected',
      githubToken: 'ghp_restored',
      user: { id: 1, login: 'octocat' },
    });
    const { urlInput, apiKeyInput } = await enterBackendMode();

    fireEvent.change(urlInput, { target: { value: 'https://backend.example.com' } });
    fireEvent.change(apiKeyInput, { target: { value: 'secret' } });
    fireEvent.click(screen.getByRole('button', { name: '连接并恢复数据' }));

    await waitFor(() =>
      expect(mocks.store.setUser).toHaveBeenCalledWith({ id: 1, login: 'octocat' }),
    );
    expect(mocks.syncBackendData).toHaveBeenCalledOnce();
    expect(mocks.store.setGitHubToken).toHaveBeenCalledWith('ghp_restored');
    expect(mocks.syncBackendData.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.store.setUser.mock.invocationCallOrder[0],
    );
  });

  it('后端数据同步失败时不提交登录状态', async () => {
    mocks.restoreBackendSession.mockResolvedValue({
      status: 'connected',
      githubToken: 'ghp_restored',
      user: { id: 1, login: 'octocat' },
    });
    mocks.syncBackendData.mockRejectedValueOnce(new Error('sync failed'));
    const { urlInput, apiKeyInput } = await enterBackendMode();

    fireEvent.change(urlInput, { target: { value: 'https://backend.example.com' } });
    fireEvent.change(apiKeyInput, { target: { value: 'secret' } });
    fireEvent.click(screen.getByRole('button', { name: '连接并恢复数据' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('登录失败，请稍后重试');
    expect(alert).not.toHaveTextContent('sync failed');
    expect(mocks.store.setUser).not.toHaveBeenCalled();
    expect(mocks.store.setGitHubToken).not.toHaveBeenCalled();
    expect(mocks.store.setBackendApiSecret).toHaveBeenLastCalledWith(null);
  });

  it('令牌配置流程同步失败时不提交登录状态', async () => {
    mocks.restoreBackendSession.mockResolvedValue({ status: 'github-token-required' });
    mocks.setupBackendGitHubToken.mockResolvedValue({ id: 1, login: 'octocat' });
    mocks.syncBackendData.mockRejectedValueOnce(new Error('sync failed'));
    const { urlInput, apiKeyInput } = await enterBackendMode();

    fireEvent.change(urlInput, { target: { value: 'https://backend.example.com' } });
    fireEvent.change(apiKeyInput, { target: { value: 'secret' } });
    fireEvent.click(screen.getByRole('button', { name: '连接并恢复数据' }));

    const tokenInput = await screen.findByLabelText('GitHub 个人访问令牌');
    fireEvent.change(tokenInput, { target: { value: 'ghp_new' } });
    fireEvent.click(screen.getByRole('button', { name: '保存并继续' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('配置失败，请稍后重试');
    expect(alert).not.toHaveTextContent('sync failed');
    expect(mocks.store.setUser).not.toHaveBeenCalled();
    expect(mocks.store.setGitHubToken).not.toHaveBeenCalled();
  });

  it('当本地存在已归档的自定义分类时弹出冲突确认对话框并确认覆盖', async () => {
    mocks.store.accountWorkspaces = {
      '1': {
        repositories: [],
        customCategories: [{ id: 'cat-1', name: 'Cat', icon: '', isCustom: true, keywords: [] }],
      },
    };
    mocks.restoreBackendSession.mockResolvedValue({
      status: 'connected',
      githubToken: 'ghp_restored',
      user: { id: 1, login: 'octocat' },
    });
    const { urlInput, apiKeyInput } = await enterBackendMode();

    fireEvent.change(urlInput, { target: { value: 'https://backend.example.com' } });
    fireEvent.change(apiKeyInput, { target: { value: 'secret' } });
    fireEvent.click(screen.getByRole('button', { name: '连接并恢复数据' }));

    expect(await screen.findByText('本地数据冲突')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '使用后端数据' }));

    await waitFor(() =>
      expect(mocks.store.setUser).toHaveBeenCalledWith({ id: 1, login: 'octocat' }),
    );
    expect(mocks.syncBackendData).toHaveBeenCalledOnce();
    expect(mocks.store.setGitHubToken).toHaveBeenCalledWith('ghp_restored');
  });

  it('冲突确认对话框支持“保留本地数据并登录”与“取消”回滚凭据', async () => {
    mocks.store.backendApiSecret = 'previous-secret';
    mocks.store.accountWorkspaces = {
      '1': {
        repositories: [],
        customCategories: [{ id: 'cat-1', name: 'Cat', icon: '', isCustom: true, keywords: [] }],
      },
    };
    mocks.restoreBackendSession.mockResolvedValue({
      status: 'connected',
      githubToken: 'ghp_restored',
      user: { id: 1, login: 'octocat' },
    });
    const { urlInput, apiKeyInput } = await enterBackendMode();

    fireEvent.change(urlInput, { target: { value: 'https://backend.example.com' } });
    fireEvent.change(apiKeyInput, { target: { value: 'new-secret' } });
    fireEvent.click(screen.getByRole('button', { name: '连接并恢复数据' }));

    expect(await screen.findByText('本地数据冲突')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '使用后端数据' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保留本地数据并登录' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '取消' })).toBeInTheDocument();

    // Click Cancel: should NOT sign in, and should rollback backendApiSecret to previous value
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() => {
      expect(screen.queryByText('本地数据冲突')).not.toBeInTheDocument();
    });
    expect(mocks.store.setUser).not.toHaveBeenCalled();
    expect(mocks.store.setGitHubToken).not.toHaveBeenCalled();
    expect(mocks.syncBackendData).not.toHaveBeenCalled();
    expect(mocks.store.setBackendApiSecret).toHaveBeenLastCalledWith('previous-secret');

    // Submit again and choose "Keep local and sign in"
    fireEvent.click(screen.getByRole('button', { name: '连接并恢复数据' }));
    expect(await screen.findByText('本地数据冲突')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '保留本地数据并登录' }));

    await waitFor(() =>
      expect(mocks.store.setUser).toHaveBeenCalledWith({ id: 1, login: 'octocat' }),
    );
    expect(mocks.syncBackendData).not.toHaveBeenCalled();
    expect(mocks.store.setGitHubToken).toHaveBeenCalledWith('ghp_restored');
  });

  it('顶部语言和主题控制栏位于正常文档流而非 fixed 定位', () => {
    render(
      <TooltipProvider>
        <LoginScreen />
      </TooltipProvider>,
    );

    const header = screen.getByRole('banner');
    expect(header.className).not.toContain('fixed');
    expect(header.parentElement?.className).toContain('z-toolbar');
  });

  it('卸载时若冲突确认对话框仍打开，不触发凭据回滚或登录', async () => {
    mocks.store.backendApiSecret = 'previous-secret';
    mocks.store.accountWorkspaces = {
      '1': {
        repositories: [],
        customCategories: [{ id: 'cat-1', name: 'Cat', icon: '', isCustom: true, keywords: [] }],
      },
    };
    mocks.restoreBackendSession.mockResolvedValue({
      status: 'connected',
      githubToken: 'ghp_restored',
      user: { id: 1, login: 'octocat' },
    });
    const view = render(
      <TooltipProvider>
        <LoginScreen />
      </TooltipProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /已有后端数据/ }));
    const urlInput = await screen.findByLabelText('后端 URL');
    const apiKeyInput = screen.getByLabelText('API 密钥');

    fireEvent.change(urlInput, { target: { value: 'https://backend.example.com' } });
    fireEvent.change(apiKeyInput, { target: { value: 'new-secret' } });
    fireEvent.click(screen.getByRole('button', { name: '连接并恢复数据' }));
    expect(await screen.findByText('本地数据冲突')).toBeInTheDocument();

    mocks.store.setBackendApiSecret.mockClear();
    view.unmount();

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.store.setBackendApiSecret).not.toHaveBeenCalled();
    expect(mocks.store.setUser).not.toHaveBeenCalled();
    expect(mocks.syncBackendData).not.toHaveBeenCalled();
  });
});

describe('LoginScreen 后端 URL 预填', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    mocks.configuredBackendUrl = null;
  });

  it('桌面端 file:// origin 不预填无效地址', async () => {
    vi.stubGlobal('location', { protocol: 'file:', origin: 'file://' } as unknown as Location);

    const { urlInput } = await enterBackendMode();

    expect(urlInput).toHaveValue('');
  });

  it('Web 部署时预填同源地址', async () => {
    vi.stubGlobal('location', {
      protocol: 'https:',
      origin: 'https://app.example.com',
    } as unknown as Location);

    const { urlInput } = await enterBackendMode();

    expect(urlInput).toHaveValue('https://app.example.com');
  });

  it('记住的后端地址优先于同源地址', async () => {
    mocks.configuredBackendUrl = 'https://stored.example/api';

    const { urlInput } = await enterBackendMode();

    expect(urlInput).toHaveValue('https://stored.example');
  });
});

describe('LoginScreen token sync retry & unmount safety', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('surfaces unexpected syncTokenToBackend rejection during retry via alert', async () => {
    mocks.authenticateWithGitHub.mockResolvedValue({ id: 1, login: 'octocat' });
    mocks.syncTokenToBackend
      .mockResolvedValueOnce({ ok: false })
      .mockRejectedValueOnce(new Error('network timeout'));

    render(
      <TooltipProvider>
        <LoginScreen />
      </TooltipProvider>,
    );
    fireEvent.change(screen.getByLabelText('GitHub 个人访问令牌'), {
      target: { value: 'ghp_test_token' },
    });
    fireEvent.click(screen.getByRole('button', { name: '连接到GitHub' }));

    const retryButton = await screen.findByRole('button', { name: /重试同步/ });
    fireEvent.click(retryButton);

    const timeoutAlert = await screen.findByText(/请求超时/);
    expect(timeoutAlert).toBeInTheDocument();
    expect(screen.queryByText('network timeout')).not.toBeInTheDocument();
    expect(mocks.store.setUser).not.toHaveBeenCalled();
    expect(mocks.store.setGitHubToken).not.toHaveBeenCalled();
  });

  it('does not commit auth state when unmounted while syncTokenToBackend is pending', async () => {
    let resolveSync!: (value: { ok: boolean }) => void;
    mocks.authenticateWithGitHub.mockResolvedValue({ id: 1, login: 'octocat' });
    mocks.syncTokenToBackend.mockImplementation(
      () =>
        new Promise<{ ok: boolean }>((resolve) => {
          resolveSync = resolve;
        }),
    );

    const { unmount } = render(
      <TooltipProvider>
        <LoginScreen />
      </TooltipProvider>,
    );
    fireEvent.change(screen.getByLabelText('GitHub 个人访问令牌'), {
      target: { value: 'ghp_test_token' },
    });
    fireEvent.click(screen.getByRole('button', { name: '连接到GitHub' }));

    await waitFor(() => expect(mocks.syncTokenToBackend).toHaveBeenCalledOnce());
    unmount();
    resolveSync({ ok: true });
    await Promise.resolve();

    expect(mocks.store.setGitHubToken).not.toHaveBeenCalled();
    expect(mocks.store.setUser).not.toHaveBeenCalled();
  });
});

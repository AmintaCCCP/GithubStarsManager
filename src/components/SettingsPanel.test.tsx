import fs from 'node:fs';
import path from 'node:path';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { SettingsPanel } from './SettingsPanel';
import { isElectron } from '../services/electronProxy';
import { useAppStore } from '../store/useAppStore';

vi.mock('../services/electronProxy', () => ({
  isElectron: vi.fn(() => false),
}));

const hookState = vi.hoisted(() => ({
  backendAvailable: false,
  unindexedRepoCount: 0,
  throwInAppearance: false,
  suspendInAppearance: false,
}));

vi.mock('../features/settings/hooks/useBackendAvailability', () => ({
  useBackendAvailability: () => hookState.backendAvailable,
}));

vi.mock('../features/settings/hooks/useUnindexedRepoCount', () => ({
  useUnindexedRepoCount: () => hookState.unindexedRepoCount,
}));

vi.mock('../store/useAppStore', () => ({
  useAppStore: vi.fn(),
}));

vi.mock('./settings/AppearancePanel', () => ({
  AppearancePanel: () => {
    if (hookState.suspendInAppearance) {
      throw new Promise(() => {});
    }
    if (hookState.throwInAppearance) {
      throw new Error('Failed to load AppearancePanel chunk');
    }
    return <div data-testid="AppearancePanel-content" />;
  },
}));
vi.mock('./settings/GeneralPanel', () => ({
  GeneralPanel: () => <div data-testid="GeneralPanel-content" />,
}));
vi.mock('./settings/AIConfigPanel', () => ({
  AIConfigPanel: () => <div data-testid="AIConfigPanel-content" />,
}));
vi.mock('./settings/WebDAVPanel', () => ({
  WebDAVPanel: () => <div data-testid="WebDAVPanel-content" />,
}));
vi.mock('./settings/BackupPanel', () => ({
  BackupPanel: () => <div data-testid="BackupPanel-content" />,
}));
vi.mock('./settings/BackendPanel', () => ({
  BackendPanel: () => <div data-testid="BackendPanel-content" />,
}));
vi.mock('./settings/CategoryPanel', () => ({
  CategoryPanel: () => <div data-testid="CategoryPanel-content" />,
}));
vi.mock('./settings/DataManagementPanel', () => ({
  DataManagementPanel: ({ activeSubSection }: { activeSubSection?: string }) => (
    <div data-testid="DataManagementPanel-content" data-subsection={activeSubSection ?? 'backup'} />
  ),
}));
vi.mock('./settings/NetworkPanel', () => ({
  NetworkPanel: () => <div data-testid="NetworkPanel-content" />,
}));
vi.mock('./settings/DiagnosticLogsPanel', () => ({
  DiagnosticLogsPanel: () => <div data-testid="DiagnosticLogsPanel-content" />,
}));
vi.mock('./settings/MenuManagementPanel', () => ({
  MenuManagementPanel: () => <div data-testid="MenuManagementPanel-content" />,
}));
vi.mock('./settings/StarSyncPanel', () => ({
  StarSyncPanel: () => <div data-testid="StarSyncPanel-content" />,
}));
vi.mock('./settings/VectorSearchSettings', () => ({
  VectorSearchSettings: () => <div data-testid="VectorSearchSettings-content" />,
}));
vi.mock('./settings/McpSettingsPanel', () => ({
  McpSettingsPanel: () => <div data-testid="McpSettingsPanel-content" />,
}));
vi.mock('./settings/PluginSettingsPanel', () => ({
  PluginSettingsPanel: () => <div data-testid="PluginSettingsPanel-content" />,
}));

vi.mock('./ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
    open ? <div data-testid="dialog-portal">{children}</div> : null,
  DialogContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

const storeState = {
  language: 'zh' as const,
  setCurrentView: vi.fn(),
  settingsReturnView: null as
    'repositories' | 'gists' | 'releases' | 'forks' | 'settings' | 'subscription' | null,
};

const mockUseAppStore = vi.mocked(useAppStore);
const mockIsElectron = vi.mocked(isElectron);

const getSidebar = () => document.querySelector<HTMLElement>('[data-context-sidebar="settings"]');

const expectSidebarTabs = (present: string[], absent: string[] = []) => {
  const sidebar = getSidebar();
  expect(sidebar).not.toBeNull();
  for (const label of present) {
    expect(
      within(sidebar as HTMLElement).getByRole('tab', { name: new RegExp(label) }),
    ).toBeTruthy();
  }
  for (const label of absent) {
    expect(
      within(sidebar as HTMLElement).queryByRole('tab', { name: new RegExp(label) }),
    ).toBeNull();
  }
};

beforeEach(() => {
  vi.clearAllMocks();
  if (typeof Element.prototype.scrollTo !== 'function') {
    Element.prototype.scrollTo = vi.fn();
  }
  hookState.backendAvailable = false;
  hookState.unindexedRepoCount = 0;
  hookState.throwInAppearance = false;
  mockIsElectron.mockReturnValue(false);
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
  mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
    selector ? selector(storeState) : storeState) as typeof useAppStore);
});

afterEach(() => {
  sessionStorage.clear();
});

describe('SettingsPanel consolidated navigation and ownership', () => {
  it('独立页面模式：标准 Web 模式默认仅展开 5 个常用设置，高级设置默认折叠，无仓库分类', () => {
    render(<SettingsPanel isOpen />);

    expect(document.querySelectorAll('[data-context-sidebar="settings"]')).toHaveLength(1);

    const sidebar = getSidebar() as HTMLElement;
    const tablist = within(sidebar).getByRole('tablist', { name: '设置标签页' });
    expect(within(tablist).getAllByRole('tab')).toHaveLength(5);
    expectSidebarTabs(
      ['通用', '外观设置', '同步与备份', 'AI 与搜索', '工作区'],
      ['WebDAV 与后端', '网络设置', '诊断', '扩展'],
    );

    const advancedToggle = within(sidebar).getByRole('button', { name: '高级设置' });
    expect(advancedToggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(advancedToggle);
    expect(advancedToggle).toHaveAttribute('aria-expanded', 'true');
    expectSidebarTabs(
      ['通用', '外观设置', '同步与备份', 'AI 与搜索', '工作区', 'WebDAV 与后端', '诊断'],
      ['网络设置', '扩展'],
    );

    // 仓库分类导航不允许串入设置页
    expect(screen.queryByText('仓库分类')).toBeNull();
    expect(screen.queryByText('添加分类')).toBeNull();
  });

  it('Modal 模式：不渲染 data-context-sidebar，保留设置标签页与搜索', () => {
    render(<SettingsPanel isOpen isModal onClose={vi.fn()} />);

    expect(document.querySelectorAll('[data-context-sidebar="settings"]')).toHaveLength(0);
    expect(screen.getAllByRole('tablist', { name: '设置标签页' }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('tab', { name: '通用' }).length).toBeGreaterThan(0);
    expect(screen.queryByText('仓库分类')).toBeNull();
  });

  it('切到工作区后分类管理与菜单管理子标签可正常切换', async () => {
    const scrollToSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    render(<SettingsPanel isOpen />);

    const sidebar = getSidebar() as HTMLElement;
    fireEvent.click(within(sidebar).getByRole('tab', { name: '工作区' }));

    await waitFor(() => {
      expect(screen.getByTestId('CategoryPanel-content')).toBeTruthy();
    });
    expect(scrollToSpy).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
    expect(screen.getByRole('tabpanel', { name: '工作区' })).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: '菜单管理' }));
    await waitFor(() => {
      expect(screen.getByTestId('MenuManagementPanel-content')).toBeTruthy();
    });

    scrollToSpy.mockRestore();
  });

  it('Modal 切换 Tab 不改变文档滚动位置', async () => {
    const scrollToSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    render(<SettingsPanel isOpen isModal onClose={vi.fn()} />);

    const desktopTablist = screen.getAllByRole('tablist', { name: '设置标签页' })[0];
    fireEvent.click(within(desktopTablist).getByRole('tab', { name: '工作区' }));

    await waitFor(() => {
      expect(screen.getByTestId('CategoryPanel-content')).toBeTruthy();
    });
    expect(scrollToSpy).not.toHaveBeenCalled();
    scrollToSpy.mockRestore();
  });
});

describe('SettingsPanel conditional tabs matrix (7.7)', () => {
  it('纯 SPA：扩展与网络设置隐藏，展开高级设置后诊断直接渲染日志且无子标签条', async () => {
    render(<SettingsPanel isOpen />);
    const sidebar = getSidebar() as HTMLElement;
    fireEvent.click(within(sidebar).getByRole('button', { name: '高级设置' }));
    expectSidebarTabs(['WebDAV 与后端', '诊断'], ['网络设置', '扩展']);

    fireEvent.click(within(sidebar).getByRole('tab', { name: '诊断' }));
    const tabpanel = screen.getByRole('tabpanel', { name: '诊断' });
    expect(await screen.findByTestId('DiagnosticLogsPanel-content')).toBeTruthy();
    expect(within(tabpanel).queryByRole('tablist')).toBeNull();
    expect(screen.queryByRole('tab', { name: '网络设置' })).toBeNull();
  });

  it('backend-only：展开高级设置后可见网络设置、诊断与扩展，诊断无子标签条，扩展仅含 MCP服务', async () => {
    hookState.backendAvailable = true;
    render(<SettingsPanel isOpen />);
    const sidebar = getSidebar() as HTMLElement;
    fireEvent.click(within(sidebar).getByRole('button', { name: '高级设置' }));
    expectSidebarTabs(['WebDAV 与后端', '网络设置', '诊断', '扩展']);

    fireEvent.click(within(sidebar).getByRole('tab', { name: '诊断' }));
    const diagnosticsPanel = screen.getByRole('tabpanel', { name: '诊断' });
    expect(await screen.findByTestId('DiagnosticLogsPanel-content')).toBeTruthy();
    expect(within(diagnosticsPanel).queryByRole('tablist')).toBeNull();
    expect(within(diagnosticsPanel).queryByRole('tab', { name: '网络设置' })).toBeNull();

    fireEvent.click(within(sidebar).getByRole('tab', { name: '网络设置' }));
    await waitFor(() => {
      expect(screen.getByTestId('NetworkPanel-content')).toBeTruthy();
    });

    fireEvent.click(within(sidebar).getByRole('tab', { name: '扩展' }));
    await waitFor(() => {
      expect(screen.getByTestId('McpSettingsPanel-content')).toBeTruthy();
    });
    expect(screen.queryByRole('tab', { name: '插件管理' })).toBeNull();
  });

  it('Electron：展开高级设置后网络设置为独立项，诊断无子标签条，扩展含 MCP服务 与 插件管理', async () => {
    mockIsElectron.mockReturnValue(true);
    render(<SettingsPanel isOpen />);
    const sidebar = getSidebar() as HTMLElement;
    fireEvent.click(within(sidebar).getByRole('button', { name: '高级设置' }));
    expectSidebarTabs(['WebDAV 与后端', '网络设置', '诊断', '扩展']);

    fireEvent.click(within(sidebar).getByRole('tab', { name: '诊断' }));
    const diagnosticsPanel = screen.getByRole('tabpanel', { name: '诊断' });
    expect(await screen.findByTestId('DiagnosticLogsPanel-content')).toBeTruthy();
    expect(within(diagnosticsPanel).queryByRole('tablist')).toBeNull();

    fireEvent.click(within(sidebar).getByRole('tab', { name: '网络设置' }));
    await waitFor(() => {
      expect(screen.getByTestId('NetworkPanel-content')).toBeTruthy();
    });

    fireEvent.click(within(sidebar).getByRole('tab', { name: '扩展' }));
    expect(screen.getByRole('tab', { name: 'MCP服务' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: '插件管理' })).toBeTruthy();
  });
});

describe('SettingsPanel search and mobile section picker', () => {
  it('搜索关键词 token / backup / cache 可直达对应分组和子面板', async () => {
    render(<SettingsPanel isOpen />);

    const searchInputs = screen.getAllByRole('searchbox', { name: '搜索设置' });
    const desktopSearch = searchInputs[0];

    // Search "backup" -> navigates to Sync & Data -> Backup
    fireEvent.change(desktopSearch, { target: { value: 'backup' } });
    fireEvent.keyDown(desktopSearch, { key: 'Enter' });

    await waitFor(() => {
      expect(screen.getByTestId('BackupPanel-content')).toBeTruthy();
    });

    // Search "cache" -> navigates to Sync & Data -> DataManagement (cache sub-section)
    fireEvent.change(desktopSearch, { target: { value: 'cache' } });
    fireEvent.keyDown(desktopSearch, { key: 'Enter' });

    await waitFor(() => {
      const dataPanel = screen.getByTestId('DataManagementPanel-content');
      expect(dataPanel).toBeTruthy();
      expect(dataPanel.getAttribute('data-subsection')).toBe('cache');
    });

    // Search "token" -> navigates back to General
    fireEvent.change(desktopSearch, { target: { value: 'token' } });
    fireEvent.keyDown(desktopSearch, { key: 'Enter' });

    await waitFor(() => {
      expect(screen.getByTestId('GeneralPanel-content')).toBeTruthy();
    });
  });

  it('搜索框使用设计系统 field-surface，侧栏头部与搜索容器具备 shrink-0', () => {
    render(<SettingsPanel isOpen />);

    const sidebar = getSidebar() as HTMLElement;
    const header = sidebar.querySelector('.context-sidebar-head') as HTMLElement;
    expect(header.classList.contains('shrink-0')).toBe(true);

    const searchInput = within(sidebar).getByRole('searchbox', { name: '搜索设置' });
    expect(searchInput.classList.contains('field-surface')).toBe(true);

    const searchWrapper = searchInput.closest('.shrink-0');
    expect(searchWrapper).not.toBeNull();
    expect(sidebar.contains(searchWrapper)).toBe(true);
  });

  it('移动端渲染分组选择器触发按钮而非水平滚动标签条', () => {
    render(<SettingsPanel isOpen />);

    const pickerTrigger = screen.getByRole('button', { name: '选择设置分组' });
    expect(pickerTrigger).toBeTruthy();
    expect(pickerTrigger.textContent).toContain('通用');
    expect(pickerTrigger.textContent).toContain('常用设置');
  });

  it('supports Ctrl+K, /, and scoped Escape search shortcuts on desktop', () => {
    render(<SettingsPanel isOpen />);

    const searchInputs = screen.getAllByRole('searchbox', {
      name: '搜索设置',
    }) as HTMLInputElement[];
    const desktopSearch = searchInputs[0];

    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
    expect(document.activeElement).toBe(desktopSearch);

    fireEvent.change(desktopSearch, { target: { value: 'backup' } });
    expect(desktopSearch.value).toBe('backup');

    fireEvent.keyDown(desktopSearch, { key: 'Escape' });
    expect(desktopSearch.value).toBe('');

    fireEvent.keyDown(desktopSearch, { key: 'Escape' });
    expect(document.activeElement).not.toBe(desktopSearch);

    fireEvent.keyDown(document, { key: '/' });
    expect(document.activeElement).toBe(desktopSearch);
  });
});

describe('SettingsPanel legacy tab routing, pending tab and event navigation', () => {
  it('sessionStorage pending tab 在挂载时映射到合并后的分区与子标签', async () => {
    sessionStorage.setItem('gsm:pending-settings-tab', 'data');

    render(<SettingsPanel isOpen />);

    expect(await screen.findByTestId('DataManagementPanel-content')).toBeTruthy();
    expect(sessionStorage.getItem('gsm:pending-settings-tab')).toBeNull();
  });

  it('历史 tab=webdav / tab=backup / tab=data 均映射到同步与数据并激活对应子标签', async () => {
    window.history.replaceState(null, '', '/#/settings?tab=webdav');
    render(<SettingsPanel isOpen />);

    expect(await screen.findByTestId('WebDAVPanel-content')).toBeTruthy();

    act(() => {
      window.dispatchEvent(
        new CustomEvent('gsm:navigate-to-settings-tab', {
          detail: { tab: 'backup', fromHash: true },
        }),
      );
    });
    await waitFor(() => {
      expect(screen.getByTestId('BackupPanel-content')).toBeTruthy();
    });

    act(() => {
      window.dispatchEvent(
        new CustomEvent('gsm:navigate-to-settings-tab', {
          detail: { tab: 'data', fromHash: true },
        }),
      );
    });
    await waitFor(() => {
      expect(screen.getByTestId('DataManagementPanel-content')).toBeTruthy();
    });
  });

  it('历史 tab=network 与 tab=logs 分别直达 NetworkPanel 与 DiagnosticLogsPanel', async () => {
    hookState.backendAvailable = true;
    window.history.replaceState(null, '', '/#/settings?tab=network');
    render(<SettingsPanel isOpen />);

    expect(await screen.findByTestId('NetworkPanel-content')).toBeTruthy();

    act(() => {
      window.dispatchEvent(
        new CustomEvent('gsm:navigate-to-settings-tab', {
          detail: { tab: 'logs', fromHash: true },
        }),
      );
    });
    await waitFor(() => {
      expect(screen.getByTestId('DiagnosticLogsPanel-content')).toBeTruthy();
    });
    const diagnosticsPanel = screen.getByRole('tabpanel', { name: '诊断' });
    expect(within(diagnosticsPanel).queryByRole('tablist')).toBeNull();
  });

  it('隐藏网络分区时 tab=network 回落到诊断日志且不残留隐藏分区状态', async () => {
    window.history.replaceState(null, '', '/#/settings?tab=network');
    const { rerender } = render(<SettingsPanel isOpen />);

    expect(await screen.findByTestId('DiagnosticLogsPanel-content')).toBeTruthy();
    expect(screen.queryByTestId('NetworkPanel-content')).toBeNull();
    const sidebar = getSidebar() as HTMLElement;
    expect(within(sidebar).getByRole('tab', { name: '诊断' }).getAttribute('aria-selected')).toBe(
      'true',
    );

    act(() => {
      window.dispatchEvent(
        new CustomEvent('gsm:navigate-to-settings-tab', {
          detail: { tab: 'network' },
        }),
      );
    });
    await waitFor(() => {
      expect(screen.getByTestId('DiagnosticLogsPanel-content')).toBeTruthy();
    });
    expect(window.location.hash).toBe('#/settings?tab=diagnostics');

    hookState.backendAvailable = true;
    rerender(<SettingsPanel isOpen />);
    expect(await screen.findByTestId('DiagnosticLogsPanel-content')).toBeTruthy();
    expect(screen.queryByTestId('NetworkPanel-content')).toBeNull();
    expect(within(getSidebar() as HTMLElement).getByRole('tab', { name: '网络设置' })).toBeTruthy();
  });

  it('隐藏网络分区时来自 hash 的 network 导航也回退并用 replace 更新 hash', async () => {
    window.history.replaceState(null, '', '/#/settings?tab=network');
    render(<SettingsPanel isOpen />);
    expect(await screen.findByTestId('DiagnosticLogsPanel-content')).toBeTruthy();

    act(() => {
      window.dispatchEvent(
        new CustomEvent('gsm:navigate-to-settings-tab', {
          detail: { tab: 'network', fromHash: true },
        }),
      );
    });
    await waitFor(() => {
      expect(window.location.hash).toBe('#/settings?tab=diagnostics');
    });
    expect(screen.getByTestId('DiagnosticLogsPanel-content')).toBeTruthy();
  });

  it('隐藏网络分区时待处理 network 导航回落到诊断日志', async () => {
    sessionStorage.setItem('gsm:pending-settings-tab', 'network');
    render(<SettingsPanel isOpen />);

    await waitFor(() => {
      expect(screen.getByTestId('DiagnosticLogsPanel-content')).toBeTruthy();
    });
    expect(window.location.hash).toBe('#/settings?tab=diagnostics');
  });

  it('运行时隐藏网络分区时将已激活的 network 归一化到诊断日志、同步 hash 且恢复后不再跳回', async () => {
    hookState.backendAvailable = true;
    const { rerender } = render(<SettingsPanel isOpen />);

    const sidebar = getSidebar() as HTMLElement;
    fireEvent.click(within(sidebar).getByRole('button', { name: '高级设置' }));
    fireEvent.click(within(sidebar).getByRole('tab', { name: '网络设置' }));
    await waitFor(() => {
      expect(screen.getByTestId('NetworkPanel-content')).toBeTruthy();
    });
    expect(window.location.hash).toBe('#/settings?tab=network');

    hookState.backendAvailable = false;
    rerender(<SettingsPanel isOpen />);
    await waitFor(() => {
      expect(screen.getByTestId('DiagnosticLogsPanel-content')).toBeTruthy();
    });
    expect(screen.queryByTestId('GeneralPanel-content')).toBeNull();
    expect(screen.queryByTestId('NetworkPanel-content')).toBeNull();
    expect(window.location.hash).toBe('#/settings?tab=diagnostics');

    hookState.backendAvailable = true;
    rerender(<SettingsPanel isOpen />);
    expect(screen.getByTestId('DiagnosticLogsPanel-content')).toBeTruthy();
    expect(screen.queryByTestId('NetworkPanel-content')).toBeNull();
    expect(window.location.hash).toBe('#/settings?tab=diagnostics');
  });

  it('Modal 模式下运行时隐藏网络分区不会改写 window.location.hash', async () => {
    hookState.backendAvailable = true;
    window.history.replaceState(null, '', '/#/repos');
    const { rerender } = render(<SettingsPanel isOpen isModal onClose={vi.fn()} />);

    const desktopTablist = screen.getAllByRole('tablist', { name: '设置标签页' })[0];
    fireEvent.click(within(desktopTablist).getByRole('button', { name: '高级设置' }));
    fireEvent.click(within(desktopTablist).getByRole('tab', { name: '网络设置' }));
    await waitFor(() => {
      expect(screen.getByTestId('NetworkPanel-content')).toBeTruthy();
    });
    expect(window.location.hash).toBe('#/repos');

    hookState.backendAvailable = false;
    rerender(<SettingsPanel isOpen isModal onClose={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByTestId('DiagnosticLogsPanel-content')).toBeTruthy();
    });
    expect(window.location.hash).toBe('#/repos');
  });

  it('gsm:navigate-to-settings-tab 事件继续生效', async () => {
    render(<SettingsPanel isOpen />);

    act(() => {
      window.dispatchEvent(
        new CustomEvent('gsm:navigate-to-settings-tab', {
          detail: { tab: 'vectorSearch' },
        }),
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('VectorSearchSettings-content')).toBeTruthy();
    });
  });

  it('已挂载状态下收到 gsm:navigate-to-settings-tab 事件时消费并清除 pending tab', async () => {
    render(<SettingsPanel isOpen />);

    sessionStorage.setItem('gsm:pending-settings-tab', 'ai');
    act(() => {
      window.dispatchEvent(
        new CustomEvent('gsm:navigate-to-settings-tab', {
          detail: { tab: 'ai', fromHash: true },
        }),
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('AIConfigPanel-content')).toBeTruthy();
    });
    expect(sessionStorage.getItem('gsm:pending-settings-tab')).toBeNull();

    // 导航到当前已激活的同一 tab 时同样必须清除 pending tab
    sessionStorage.setItem('gsm:pending-settings-tab', 'ai');
    act(() => {
      window.dispatchEvent(
        new CustomEvent('gsm:navigate-to-settings-tab', {
          detail: { tab: 'ai', fromHash: true },
        }),
      );
    });
    expect(sessionStorage.getItem('gsm:pending-settings-tab')).toBeNull();
  });

  it('从其他视图深链进入设置时显示返回原视图按钮并支持一键返回', () => {
    storeState.settingsReturnView = 'repositories';
    render(<SettingsPanel isOpen />);

    const returnButtons = screen.getAllByRole('button', { name: /返回/ });
    expect(returnButtons.length).toBeGreaterThan(0);

    fireEvent.click(returnButtons[0]);
    expect(storeState.setCurrentView).toHaveBeenCalledWith('repositories');
  });
});

describe('SettingsPanel lazy-loading & error boundary regression', () => {
  it('默认通用标签同步渲染 GeneralPanel，不显示加载占位', () => {
    render(<SettingsPanel isOpen />);

    expect(screen.getByTestId('GeneralPanel-content')).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('通过轻量级 hook 保留 AI 与搜索 及 向量搜索 的未索引徽标数量', async () => {
    hookState.unindexedRepoCount = 7;
    render(<SettingsPanel isOpen />);

    const sidebar = getSidebar() as HTMLElement;
    const aiSearchTab = within(sidebar).getByRole('tab', { name: /AI 与搜索/ });
    expect(aiSearchTab.textContent).toContain('7');

    fireEvent.click(aiSearchTab);
    expect(await screen.findByTestId('AIConfigPanel-content')).toBeTruthy();
    const vectorSubTab = screen.getByRole('tab', { name: /向量搜索/ });
    expect(vectorSubTab.textContent).toContain('7');
  });

  it('子面板加载或渲染失败时由标签级 ErrorBoundary 捕获，且切换标签后自动恢复', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    hookState.throwInAppearance = true;
    render(<SettingsPanel isOpen />);

    const sidebar = getSidebar() as HTMLElement;
    fireEvent.click(within(sidebar).getByRole('tab', { name: '外观设置' }));

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(sidebar).toBeTruthy();

    fireEvent.click(within(sidebar).getByRole('tab', { name: '通用' }));
    expect(screen.getByTestId('GeneralPanel-content')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();

    consoleErrorSpy.mockRestore();
  });

  it('源码回归：不从 ./settings barrel 或 useVectorSearchActions 静态导入非默认子面板', () => {
    const source = fs.readFileSync(path.resolve(__dirname, 'SettingsPanel.tsx'), 'utf8');

    expect(source).not.toMatch(/from\s+['"]\.\/settings['"]/);
    expect(source).not.toMatch(/useVectorSearchActions/);
    expect(source).not.toMatch(/from\s+['"]\.\/settings\/DataManagementPanel['"]/);
    expect(source).toMatch(/from\s+['"]\.\/settings\/GeneralPanel['"]/);

    const lazyPanels = [
      'AppearancePanel',
      'StarSyncPanel',
      'AIConfigPanel',
      'VectorSearchSettings',
      'WebDAVPanel',
      'BackupPanel',
      'BackendPanel',
      'DataManagementPanel',
      'CategoryPanel',
      'MenuManagementPanel',
      'DiagnosticLogsPanel',
      'NetworkPanel',
      'McpSettingsPanel',
      'PluginSettingsPanel',
    ];
    for (const panel of lazyPanels) {
      expect(source).not.toMatch(
        new RegExp(`^import\\s+[^;]*from\\s+['"]\\./settings/${panel}['"]`, 'm'),
      );
      expect(source).toMatch(new RegExp(`import\\(['"]\\./settings/${panel}['"]\\)`));
    }
    expect(source).not.toMatch(/SettingsTabLoadingFallback/);
    expect(source).toMatch(/SettingsSectionSkeleton/);
  });

  it('renders SettingsSectionSkeleton while a lazy settings tab is suspended', () => {
    hookState.suspendInAppearance = true;
    try {
      const { container } = render(<SettingsPanel isOpen />);
      const sidebar = getSidebar() as HTMLElement;
      fireEvent.click(within(sidebar).getByRole('tab', { name: '外观设置' }));

      const skeleton = container.querySelector('[data-slot="settings-section-skeleton"]');
      expect(skeleton).not.toBeNull();
      expect(skeleton).toHaveAttribute('role', 'status');
      expect(skeleton).toHaveAttribute('aria-live', 'polite');
    } finally {
      hookState.suspendInAppearance = false;
    }
  });
});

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
}));

vi.mock('../features/settings/hooks/useBackendAvailability', () => ({
  useBackendAvailability: () => hookState.backendAvailable,
}));

vi.mock('../features/settings/hooks/useVectorSearchActions', () => ({
  useVectorSearchActions: () => ({ unindexedRepoCount: hookState.unindexedRepoCount }),
}));

vi.mock('../store/useAppStore', () => ({
  useAppStore: vi.fn(),
}));

vi.mock('./settings', () => ({
  AppearancePanel: () => <div data-testid="AppearancePanel-content" />,
  GeneralPanel: () => <div data-testid="GeneralPanel-content" />,
  AIConfigPanel: () => <div data-testid="AIConfigPanel-content" />,
  WebDAVPanel: () => <div data-testid="WebDAVPanel-content" />,
  BackupPanel: () => <div data-testid="BackupPanel-content" />,
  BackendPanel: () => <div data-testid="BackendPanel-content" />,
  CategoryPanel: () => <div data-testid="CategoryPanel-content" />,
  DataManagementPanel: ({ activeSubSection }: { activeSubSection?: string }) => (
    <div data-testid="DataManagementPanel-content" data-subsection={activeSubSection ?? 'backup'} />
  ),
  NetworkPanel: () => <div data-testid="NetworkPanel-content" />,
  DiagnosticLogsPanel: () => <div data-testid="DiagnosticLogsPanel-content" />,
  MenuManagementPanel: () => <div data-testid="MenuManagementPanel-content" />,
  StarSyncPanel: () => <div data-testid="StarSyncPanel-content" />,
  VectorSearchSettings: () => <div data-testid="VectorSearchSettings-content" />,
  McpSettingsPanel: () => <div data-testid="McpSettingsPanel-content" />,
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
};

const mockUseAppStore = vi.mocked(useAppStore);
const mockIsElectron = vi.mocked(isElectron);

const getSidebar = () => document.querySelector<HTMLElement>('[data-context-sidebar="settings"]');

const expectSidebarTabs = (
  present: string[],
  absent: string[] = [],
) => {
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
  mockIsElectron.mockReturnValue(false);
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
  mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) => (
    selector ? selector(storeState) : storeState
  )) as typeof useAppStore);
});

afterEach(() => {
  sessionStorage.clear();
});

describe('SettingsPanel consolidated navigation and ownership', () => {
  it('独立页面模式：标准 Web 模式仅暴露 7 个顶层设置分组，无仓库分类', () => {
    render(<SettingsPanel isOpen />);

    expect(document.querySelectorAll('[data-context-sidebar="settings"]')).toHaveLength(1);

    const sidebar = getSidebar() as HTMLElement;
    const tablist = within(sidebar).getByRole('tablist', { name: '设置标签页' });
    expect(within(tablist).getAllByRole('tab')).toHaveLength(7);
    expectSidebarTabs(
      ['通用', '外观设置', '星标同步', 'AI 与搜索', '同步与数据', '工作区', '诊断'],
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
  it('纯 SPA：扩展与网络设置隐藏，诊断直接渲染日志且无子标签条', () => {
    render(<SettingsPanel isOpen />);
    expectSidebarTabs([], ['网络设置', '扩展']);

    const sidebar = getSidebar() as HTMLElement;
    fireEvent.click(within(sidebar).getByRole('tab', { name: '诊断' }));
    const tabpanel = screen.getByRole('tabpanel', { name: '诊断' });
    expect(screen.getByTestId('DiagnosticLogsPanel-content')).toBeTruthy();
    expect(within(tabpanel).queryByRole('tablist')).toBeNull();
    expect(screen.queryByRole('tab', { name: '网络设置' })).toBeNull();
  });

  it('backend-only：网络设置独立位于连接与诊断分组，诊断无子标签条，扩展仅含 MCP服务', async () => {
    hookState.backendAvailable = true;
    render(<SettingsPanel isOpen />);
    expectSidebarTabs(['网络设置', '诊断', '扩展']);

    const sidebar = getSidebar() as HTMLElement;
    const connectionSection = within(sidebar).getByText('连接与诊断').closest('.app-side-section') as HTMLElement;
    expect(within(connectionSection).getByRole('tab', { name: '网络设置' })).toBeTruthy();
    expect(within(connectionSection).getByRole('tab', { name: '诊断' })).toBeTruthy();

    fireEvent.click(within(sidebar).getByRole('tab', { name: '诊断' }));
    const diagnosticsPanel = screen.getByRole('tabpanel', { name: '诊断' });
    expect(screen.getByTestId('DiagnosticLogsPanel-content')).toBeTruthy();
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

  it('Electron：网络设置为独立顶层项，诊断无子标签条，扩展含 MCP服务 与 插件管理', async () => {
    mockIsElectron.mockReturnValue(true);
    render(<SettingsPanel isOpen />);
    expectSidebarTabs(['网络设置', '诊断', '扩展']);

    const sidebar = getSidebar() as HTMLElement;
    fireEvent.click(within(sidebar).getByRole('tab', { name: '诊断' }));
    const diagnosticsPanel = screen.getByRole('tabpanel', { name: '诊断' });
    expect(screen.getByTestId('DiagnosticLogsPanel-content')).toBeTruthy();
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
    expect(pickerTrigger.textContent).toContain('应用');
  });
});

describe('SettingsPanel legacy tab routing, pending tab and event navigation', () => {
  it('sessionStorage pending tab 在挂载时映射到合并后的分区与子标签', () => {
    sessionStorage.setItem('gsm:pending-settings-tab', 'data');

    render(<SettingsPanel isOpen />);

    expect(screen.getByTestId('DataManagementPanel-content')).toBeTruthy();
    expect(sessionStorage.getItem('gsm:pending-settings-tab')).toBeNull();
  });

  it('历史 tab=webdav / tab=backup / tab=data 均映射到同步与数据并激活对应子标签', async () => {
    window.history.replaceState(null, '', '/#/settings?tab=webdav');
    render(<SettingsPanel isOpen />);

    expect(screen.getByTestId('WebDAVPanel-content')).toBeTruthy();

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

    expect(screen.getByTestId('NetworkPanel-content')).toBeTruthy();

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

    expect(screen.getByTestId('DiagnosticLogsPanel-content')).toBeTruthy();
    expect(screen.queryByTestId('NetworkPanel-content')).toBeNull();
    const sidebar = getSidebar() as HTMLElement;
    expect(within(sidebar).getByRole('tab', { name: '诊断' }).getAttribute('aria-selected')).toBe('true');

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
    expect(screen.getByTestId('DiagnosticLogsPanel-content')).toBeTruthy();
    expect(screen.queryByTestId('NetworkPanel-content')).toBeNull();
    expect(within(getSidebar() as HTMLElement).getByRole('tab', { name: '网络设置' })).toBeTruthy();
  });

  it('隐藏网络分区时来自 hash 的 network 导航也回退并用 replace 更新 hash', async () => {
    window.history.replaceState(null, '', '/#/settings?tab=network');
    render(<SettingsPanel isOpen />);
    expect(screen.getByTestId('DiagnosticLogsPanel-content')).toBeTruthy();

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
});

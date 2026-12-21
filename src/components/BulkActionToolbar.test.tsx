import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BulkActionToolbar } from './BulkActionToolbar';
import { TooltipProvider } from './ui/tooltip';
import type { Repository } from '../types';
import type { RegisteredPluginAction } from '../plugins/types';

const mocks = vi.hoisted(() => ({
  useAppStore: vi.fn(),
  toast: vi.fn(),
  confirm: vi.fn(),
  pluginActions: [] as RegisteredPluginAction[],
}));

vi.mock('../store/useAppStore', () => ({
  useAppStore: (selector: (s: unknown) => unknown) => mocks.useAppStore(selector),
}));

vi.mock('../hooks/useDialog', () => ({
  useDialog: () => ({ toast: mocks.toast, confirm: mocks.confirm }),
}));

vi.mock('../plugins/hooks/usePluginActions', () => ({
  usePluginActions: () => ({ actions: mocks.pluginActions }),
}));

vi.mock('../plugins/hooks/usePluginExporters', () => ({
  usePluginExporters: () => ({ exporters: [] }),
}));

const makeRepo = (id: number, overrides: Partial<Repository> = {}): Repository => ({
  id,
  name: `repo-${id}`,
  full_name: `owner/repo-${id}`,
  description: 'Repository description',
  html_url: `https://github.com/owner/repo-${id}`,
  stargazers_count: 10,
  forks_count: 1,
  forks: 1,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  pushed_at: '2026-01-03T00:00:00.000Z',
  owner: { login: 'owner', avatar_url: 'https://example.com/avatar.png' },
  topics: [],
  ...overrides,
});

const renderToolbar = (props: React.ComponentProps<typeof BulkActionToolbar>) =>
  render(
    <TooltipProvider delayDuration={0}>
      <BulkActionToolbar {...props} />
    </TooltipProvider>,
  );

describe('BulkActionToolbar archived unstar guard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.pluginActions = [];
    mocks.useAppStore.mockImplementation((selector: (s: unknown) => unknown) =>
      selector({ language: 'zh' }));
  });

  it('disables the Unstar button with archived tooltip and aria-label when allSelectedArchived is true', async () => {
    const user = userEvent.setup();
    const onBulkAction = vi.fn().mockResolvedValue(undefined);
    const archivedRepo = makeRepo(1, { archived: true });

    renderToolbar({
      selectedCount: 1,
      repositories: [archivedRepo],
      allSelectedArchived: true,
      onSelectAll: vi.fn(),
      onDeselectAll: vi.fn(),
      onBulkAction,
      onClose: vi.fn(),
    });

    const unstarButton = screen.getByRole('button', {
      name: '所选仓库均已归档，无法取消 Star（GitHub 限制）',
    });
    expect(unstarButton).toBeDisabled();
    expect(unstarButton).not.toHaveAttribute('title');

    await user.click(unstarButton);
    expect(onBulkAction).not.toHaveBeenCalled();

    // Hovering the span wrapper still exposes the Radix tooltip for the disabled button
    const triggerWrapper = unstarButton.parentElement as HTMLElement;
    await user.hover(triggerWrapper);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      '所选仓库均已归档，无法取消 Star（GitHub 限制）',
    );
  });

  it('enables the Unstar button for mixed or non-archived selections and triggers unstar on double click', async () => {
    const user = userEvent.setup();
    const onBulkAction = vi.fn().mockResolvedValue(undefined);
    const repos = [makeRepo(1, { archived: true }), makeRepo(2, { archived: false })];

    renderToolbar({
      selectedCount: 2,
      repositories: repos,
      allSelectedArchived: false,
      onSelectAll: vi.fn(),
      onDeselectAll: vi.fn(),
      onBulkAction,
      onClose: vi.fn(),
    });

    const unstarButton = screen.getByRole('button', { name: '取消 Star' });
    expect(unstarButton).toBeEnabled();

    await user.click(unstarButton);
    expect(onBulkAction).not.toHaveBeenCalled();
    await user.click(unstarButton);
    expect(onBulkAction).toHaveBeenCalledWith('unstar', repos);
  });
});

describe('BulkActionToolbar tooltips and accessibility', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.pluginActions = [
      {
        pluginId: 'test-plugin',
        pluginName: 'Test Plugin',
        id: 'test-action',
        title: 'Run test action',
        placement: 'bulk-toolbar',
        icon: 'sparkles',
      },
    ];
    mocks.useAppStore.mockImplementation((selector: (s: unknown) => unknown) =>
      selector({ language: 'zh' }));
  });

  it('exposes localized aria-labels and Radix tooltips on hover and keyboard focus for all ten icon buttons', async () => {
    const user = userEvent.setup();
    const repo = makeRepo(1, { archived: false });

    renderToolbar({
      selectedCount: 1,
      repositories: [repo],
      allSelectedArchived: false,
      onSelectAll: vi.fn(),
      onDeselectAll: vi.fn(),
      onBulkAction: vi.fn().mockResolvedValue(undefined),
      onClose: vi.fn(),
    });

    const expectedLabels = [
      '取消 Star',
      '分类',
      'AI总结',
      '订阅 Release',
      '取消订阅 Release',
      '锁定分类',
      '解锁分类',
      '批量还原',
      '插件操作',
      '关闭工具栏',
    ];

    for (const label of expectedLabels) {
      const button = screen.getByRole('button', { name: label });
      expect(button).toHaveAttribute('aria-label', label);

      await user.hover(button);
      expect(await screen.findByRole('tooltip', { name: label })).toBeInTheDocument();
      await user.unhover(button);
      await user.keyboard('{Escape}');
    }

    // Verify keyboard focus also opens a Radix tooltip
    const categorizeButton = screen.getByRole('button', { name: '分类' });
    fireEvent.focus(categorizeButton);
    expect(await screen.findByRole('tooltip', { name: '分类' })).toBeInTheDocument();
  });

  it('hides the Radix tooltip on the armed button while its two-click confirmation popover is active', async () => {
    const user = userEvent.setup();
    const onBulkAction = vi.fn().mockResolvedValue(undefined);
    const repo = makeRepo(1, { archived: false });

    renderToolbar({
      selectedCount: 1,
      repositories: [repo],
      allSelectedArchived: false,
      onSelectAll: vi.fn(),
      onDeselectAll: vi.fn(),
      onBulkAction,
      onClose: vi.fn(),
    });

    const categorizeButton = screen.getByRole('button', { name: '分类' });

    await user.hover(categorizeButton);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('分类');

    // First click arms confirmation popover and suppresses hover tooltip for this action
    await user.click(categorizeButton);
    expect(screen.getByRole('status')).toHaveTextContent('再次点击确认批量分类');
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    // Hovering the armed button again should not show a colliding Radix tooltip
    await user.hover(categorizeButton);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    // Second click confirms and runs the bulk action
    await user.click(categorizeButton);
    expect(onBulkAction).toHaveBeenCalledWith('categorize', [repo]);
  });
});

describe('BulkActionToolbar inline unstar progress', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.pluginActions = [];
    mocks.useAppStore.mockImplementation((selector: (s: unknown) => unknown) =>
      selector({ language: 'en' }));
  });

  it('renders inline progress bar, current/total label, keep-tab-open hint, and Stop button while unstarring', async () => {
    const user = userEvent.setup();
    const onStopUnstar = vi.fn();
    const repos = [makeRepo(1), makeRepo(2), makeRepo(3)];

    renderToolbar({
      selectedCount: 3,
      repositories: repos,
      allSelectedArchived: false,
      unstarProgress: { current: 1, total: 3 },
      onStopUnstar,
      onSelectAll: vi.fn(),
      onDeselectAll: vi.fn(),
      onBulkAction: vi.fn().mockResolvedValue(undefined),
      onClose: vi.fn(),
    });

    expect(screen.getByText('Unstarring 1/3')).toBeInTheDocument();
    expect(screen.getByText('33%')).toBeInTheDocument();
    expect(screen.getByText('Runs in foreground — keep this tab open and awake')).toBeInTheDocument();

    const progressBar = screen.getByRole('progressbar');
    expect(progressBar).toHaveAttribute('aria-valuenow', '1');
    expect(progressBar).toHaveAttribute('aria-valuemax', '3');

    // Selection controls are disabled while unstarring
    expect(screen.getByRole('button', { name: 'Select All' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Deselect All' })).toBeDisabled();

    // Action buttons are hidden while progress bar is active
    expect(screen.queryByRole('button', { name: 'Unstar selected repositories' })).not.toBeInTheDocument();

    const stopButton = screen.getByRole('button', { name: 'Stop' });
    await user.click(stopButton);
    expect(onStopUnstar).toHaveBeenCalledTimes(1);
  });
});

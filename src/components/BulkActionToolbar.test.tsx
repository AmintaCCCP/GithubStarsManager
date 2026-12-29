import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BulkActionToolbar } from './BulkActionToolbar';
import { TooltipProvider } from './ui/tooltip';
import { expectLabelInAccessibleName } from '../test/accessibleNameHelpers';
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
      selector({ language: 'zh' }),
    );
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

  it('enables the Unstar button for mixed or non-archived selections and requires explicit popover confirmation', async () => {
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

    // Explicit confirmation popover appears
    const confirmButton = await screen.findByRole('button', { name: '确认取消 Star' });
    await user.click(confirmButton);
    expect(onBulkAction).toHaveBeenCalledWith('unstar', repos);
  });
});

describe('BulkActionToolbar primary actions and More dropdown', () => {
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
      selector({ language: 'zh' }),
    );
  });

  it('executes non-destructive primary actions (Categorize, AI Summary) on a single click', async () => {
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
    await user.click(categorizeButton);
    expect(onBulkAction).toHaveBeenCalledWith('categorize', [repo]);

    const summarizeButton = screen.getByRole('button', { name: 'AI 总结' });
    expectLabelInAccessibleName(summarizeButton, 'AI 总结');
    await user.click(summarizeButton);
    expect(onBulkAction).toHaveBeenCalledWith('ai-summary', [repo]);
  });

  it('groups secondary actions and plugin actions inside the More dropdown menu', async () => {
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

    // Secondary actions are not top-level buttons
    expect(screen.queryByRole('button', { name: '订阅 Release' })).not.toBeInTheDocument();

    const moreButton = screen.getByRole('button', { name: '更多' });
    await user.click(moreButton);

    expect(await screen.findByRole('menuitem', { name: '订阅 Release' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '取消订阅 Release' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '锁定分类' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '解锁分类' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '批量还原' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Run test action' })).toBeInTheDocument();

    await user.click(screen.getByRole('menuitem', { name: '锁定分类' }));
    expect(onBulkAction).toHaveBeenCalledWith('lock-category', [repo]);

    // Close button still exposes localized aria-label and Radix tooltip
    const closeButton = screen.getByRole('button', { name: '关闭工具栏' });
    await user.hover(closeButton);
    expect(await screen.findByRole('tooltip', { name: '关闭工具栏' })).toBeInTheDocument();
  });
});

describe('BulkActionToolbar inline unstar progress', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.pluginActions = [];
    mocks.useAppStore.mockImplementation((selector: (s: unknown) => unknown) =>
      selector({ language: 'en' }),
    );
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
    expect(
      screen.getByText('Runs in foreground — keep this tab open and awake'),
    ).toBeInTheDocument();

    const progressBar = screen.getByRole('progressbar');
    expect(progressBar).toHaveAttribute('aria-valuenow', '1');
    expect(progressBar).toHaveAttribute('aria-valuemax', '3');

    // Selection controls are disabled while unstarring
    expect(screen.getByRole('button', { name: 'Select All' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Deselect All' })).toBeDisabled();

    // Action buttons are hidden while progress bar is active
    expect(
      screen.queryByRole('button', { name: 'Unstar selected repositories' }),
    ).not.toBeInTheDocument();

    const stopButton = screen.getByRole('button', { name: 'Stop' });
    await user.click(stopButton);
    expect(onStopUnstar).toHaveBeenCalledTimes(1);
  });

  it('resets unstar confirmation popover when toolbar hides and reopens', async () => {
    const user = userEvent.setup();
    const repo = makeRepo(1, { archived: false });
    const baseProps: React.ComponentProps<typeof BulkActionToolbar> = {
      selectedCount: 1,
      repositories: [repo],
      allSelectedArchived: false,
      onSelectAll: vi.fn(),
      onDeselectAll: vi.fn(),
      onBulkAction: vi.fn().mockResolvedValue(undefined),
      onClose: vi.fn(),
    };

    const { rerender } = renderToolbar({ ...baseProps, isVisible: true });

    await user.click(screen.getByRole('button', { name: 'Unstar selected repositories' }));
    expect(await screen.findByRole('button', { name: 'Confirm unstar' })).toBeInTheDocument();

    // Hide toolbar and re-show it
    rerender(
      <TooltipProvider delayDuration={0}>
        <BulkActionToolbar {...baseProps} isVisible={false} />
      </TooltipProvider>,
    );
    expect(screen.queryByRole('button', { name: 'Confirm unstar' })).not.toBeInTheDocument();

    rerender(
      <TooltipProvider delayDuration={0}>
        <BulkActionToolbar {...baseProps} isVisible={true} />
      </TooltipProvider>,
    );
    expect(screen.queryByRole('button', { name: 'Confirm unstar' })).not.toBeInTheDocument();
  });
});

describe('BulkActionToolbar desktop sidebar offset layout', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.pluginActions = [];
    mocks.useAppStore.mockImplementation((selector: (s: unknown) => unknown) =>
      selector({ language: 'en', currentView: 'repositories' }),
    );
  });

  it('uses scoped desktop left-offset class and left border without full-viewport left-0 or inline left style', () => {
    const repo = makeRepo(1, { archived: false });
    const { container } = renderToolbar({
      selectedCount: 1,
      repositories: [repo],
      allSelectedArchived: false,
      onSelectAll: vi.fn(),
      onDeselectAll: vi.fn(),
      onBulkAction: vi.fn().mockResolvedValue(undefined),
      onClose: vi.fn(),
    });

    const toolbar = container.querySelector('[data-bulk-action-toolbar="true"]');
    expect(toolbar).not.toBeNull();
    expect(toolbar).toHaveClass('bulk-action-toolbar-dock', 'lg:border-s', 'lg:border-subtle');
    expect(toolbar).not.toHaveClass('left-0');
    expect(toolbar).not.toHaveClass('right-0');
    expect((toolbar as HTMLElement).style.left).toBe('');

    const innerContainer = toolbar?.firstElementChild;
    expect(innerContainer).toHaveClass('w-full', 'lg:mx-0', 'lg:max-w-none');
  });

  it('renders a dismissible pruned-selection notice above the toolbar when out-of-view selections are removed', async () => {
    const user = userEvent.setup();
    const onDismissPrunedNotice = vi.fn();
    const repos = [makeRepo(1, { archived: false }), makeRepo(2, { archived: false })];

    renderToolbar({
      selectedCount: 2,
      repositories: repos,
      allSelectedArchived: false,
      prunedSelectionCount: 2,
      onDismissPrunedNotice,
      onSelectAll: vi.fn(),
      onDeselectAll: vi.fn(),
      onBulkAction: vi.fn().mockResolvedValue(undefined),
      onClose: vi.fn(),
    });

    const notice = screen.getByTestId('bulk-selection-pruned-notice');
    expect(notice).toHaveTextContent('Removed 2 selected repositories outside the current view');

    await user.click(screen.getByRole('button', { name: 'Dismiss notice' }));
    expect(onDismissPrunedNotice).toHaveBeenCalledTimes(1);
  });

  it('preserves 4-sided paint space and disables desktop overflow clipping on action buttons container', () => {
    const repos = [makeRepo(1, { archived: false }), makeRepo(2, { archived: false })];
    renderToolbar({
      selectedCount: 2,
      repositories: repos,
      allSelectedArchived: false,
      onSelectAll: vi.fn(),
      onDeselectAll: vi.fn(),
      onBulkAction: vi.fn().mockResolvedValue(undefined),
      onClose: vi.fn(),
    });

    const buttonsContainer = screen.getByTestId('bulk-action-buttons');
    expect(buttonsContainer).toHaveClass('-m-1', 'p-1', 'lg:overflow-visible');
    expect(buttonsContainer).not.toHaveClass('sm:px-0');
    expect(buttonsContainer).not.toHaveClass('sm:pb-0');
  });
});

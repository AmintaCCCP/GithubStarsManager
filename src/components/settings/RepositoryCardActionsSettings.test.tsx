import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RepositoryCardActionsSettings } from './RepositoryCardActionsSettings';
import { useAppStore } from '../../store/useAppStore';
import {
  DEFAULT_REPOSITORY_CARD_ACTIONS,
  type RepositoryCardActionPreference,
} from '../../types/repositoryCardActions';
import { usePluginActions } from '../../plugins/hooks/usePluginActions';

vi.mock('../../plugins/hooks/usePluginActions', () => ({
  usePluginActions: vi.fn(),
}));

const mockUseAppStore = vi.mocked(useAppStore);
const mockUsePluginActions = vi.mocked(usePluginActions);

interface MockSettingsState {
  language: string;
  repositoryCardActions: RepositoryCardActionPreference[];
  setRepositoryCardActions: (actions: RepositoryCardActionPreference[]) => void;
  pluginCustomIcons: Record<string, string>;
}

describe('RepositoryCardActionsSettings', () => {
  const setRepositoryCardActions = vi.fn();
  let state: MockSettingsState;

  beforeEach(() => {
    vi.clearAllMocks();
    state = {
      language: 'zh',
      repositoryCardActions: DEFAULT_REPOSITORY_CARD_ACTIONS.map((item) => ({ ...item })),
      setRepositoryCardActions: setRepositoryCardActions.mockImplementation((actions) => {
        state.repositoryCardActions = actions;
      }),
      pluginCustomIcons: {
        'com.example.insights': 'activity',
      },
    };

    mockUseAppStore.mockImplementation(((selector?: (s: MockSettingsState) => unknown) =>
      selector ? selector(state) : state) as unknown as typeof useAppStore);

    mockUsePluginActions.mockReturnValue({
      actions: [
        {
          id: 'view-insights',
          title: '仓库洞察',
          placement: 'repository-card',
          pluginId: 'com.example.insights',
          pluginName: 'Repo Insights',
        },
      ],
      runAction: vi.fn(),
    });
  });

  const renderComponent = () =>
    render(
      <RepositoryCardActionsSettings
        title="快捷操作设置"
        hint="调整按钮顺序"
        resetLabel="恢复默认按钮排列"
        moveUpLabel={(a) => `${a}上移`}
        moveDownLabel={(a) => `${a}下移`}
        visibilityLabel={(a) => `显示${a}`}
        dragHandleLabel={(a) => `拖拽${a}排序`}
      />,
    );

  it('renders enabled plugins in the actions list alongside built-in actions', () => {
    renderComponent();

    // Built-in actions and plugin action are visible
    expect(screen.getByText('AI 分析')).toBeInTheDocument();
    expect(screen.getByText('复制仓库链接')).toBeInTheDocument();
    expect(screen.getByText('查找同类仓库')).toBeInTheDocument();
    expect(screen.getByText('仓库洞察')).toBeInTheDocument();
    expect(screen.getByText('(Repo Insights)')).toBeInTheDocument();
  });

  it('allows toggling visibility of the plugin action', async () => {
    const user = userEvent.setup();
    renderComponent();

    const switchBtn = screen.getByRole('switch', { name: '显示仓库洞察' });
    expect(switchBtn).not.toBeChecked(); // defaults to false for newly discovered plugins

    await user.click(switchBtn);
    expect(setRepositoryCardActions).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'plugin:com.example.insights:view-insights',
          visible: true,
        }),
      ]),
    );
  });

  it('allows moving the plugin action up', async () => {
    const user = userEvent.setup();
    renderComponent();

    const moveUpBtn = screen.getByRole('button', { name: '仓库洞察上移' });
    await user.click(moveUpBtn);

    expect(setRepositoryCardActions).toHaveBeenCalled();
    const lastCall = setRepositoryCardActions.mock.calls[0][0] as RepositoryCardActionPreference[];
    const pluginIndex = lastCall.findIndex(
      (a) => a.id === 'plugin:com.example.insights:view-insights',
    );
    // Originally at index 10 (after 10 built-ins), should now be at index 9
    expect(pluginIndex).toBe(9);
  });

  it('renders a drag handle for every action row', () => {
    renderComponent();

    const handles = screen.getAllByRole('button', { name: /拖拽.+排序/ });
    // 10 built-ins + 1 enabled plugin action
    expect(handles).toHaveLength(11);
  });

  it('reorders actions when a row is dragged onto another row', () => {
    renderComponent();

    const pluginHandle = screen.getByRole('button', { name: '拖拽仓库洞察排序' });
    const firstHandle = screen.getByRole('button', { name: '拖拽AI 分析排序' });
    const pluginRow = pluginHandle.closest('div[draggable]') as HTMLElement;
    const firstRow = firstHandle.closest('div[draggable]') as HTMLElement;
    expect(pluginRow).not.toBeNull();
    expect(firstRow).not.toBeNull();

    const dataTransfer = {
      setData: vi.fn(),
      effectAllowed: '',
      dropEffect: '',
    };

    // 只有按住把手后该行才可拖拽（与真实手势一致）
    fireEvent.pointerDown(pluginHandle);
    fireEvent.dragStart(pluginRow, { dataTransfer });
    fireEvent.dragOver(firstRow, { dataTransfer });
    fireEvent.drop(firstRow, { dataTransfer });
    fireEvent.dragEnd(pluginRow, { dataTransfer });

    expect(setRepositoryCardActions).toHaveBeenCalled();
    const savedActions = setRepositoryCardActions.mock
      .calls[0][0] as RepositoryCardActionPreference[];
    expect(savedActions[0].id).toBe('plugin:com.example.insights:view-insights');
    expect(savedActions.map((action) => action.id)).toEqual([
      'plugin:com.example.insights:view-insights',
      ...DEFAULT_REPOSITORY_CARD_ACTIONS.map((item) => item.id),
    ]);
  });

  it('ignores drag starts that are not armed via the drag handle', () => {
    renderComponent();

    const pluginRow = screen
      .getByRole('button', { name: '拖拽仓库洞察排序' })
      .closest('div[draggable]') as HTMLElement;
    const firstRow = screen
      .getByRole('button', { name: '拖拽AI 分析排序' })
      .closest('div[draggable]') as HTMLElement;
    const dataTransfer = {
      setData: vi.fn(),
      effectAllowed: '',
      dropEffect: '',
    };

    // 未按住把手直接拖拽：dragStart 被阻止，即便投放到另一行（真实重排尝试）也不会保存
    fireEvent.dragStart(pluginRow, { dataTransfer });
    fireEvent.drop(firstRow, { dataTransfer });

    expect(setRepositoryCardActions).not.toHaveBeenCalled();
  });

  it('clears armed state on window blur before the drag starts', () => {
    renderComponent();

    const pluginHandle = screen.getByRole('button', { name: '拖拽仓库洞察排序' });
    const pluginRow = pluginHandle.closest('div[draggable]') as HTMLElement;
    const firstRow = screen
      .getByRole('button', { name: '拖拽AI 分析排序' })
      .closest('div[draggable]') as HTMLElement;
    const dataTransfer = {
      setData: vi.fn(),
      effectAllowed: '',
      dropEffect: '',
    };

    // 按住把手后切走窗口（未发起拖拽）：armed 解除，随后 dragStart 被阻止，
    // 投放到其他行也不会触发重排
    fireEvent.pointerDown(pluginHandle);
    expect(pluginRow).toHaveAttribute('draggable', 'true');
    fireEvent.blur(window);
    expect(pluginRow).not.toHaveAttribute('draggable', 'true');
    fireEvent.dragStart(pluginRow, { dataTransfer });
    fireEvent.drop(firstRow, { dataTransfer });

    expect(setRepositoryCardActions).not.toHaveBeenCalled();
  });

  it('disarms a row after a plain handle click without dragging', () => {
    renderComponent();

    const pluginHandle = screen.getByRole('button', { name: '拖拽仓库洞察排序' });
    const pluginRow = pluginHandle.closest('div[draggable]') as HTMLElement;
    const firstRow = screen
      .getByRole('button', { name: '拖拽AI 分析排序' })
      .closest('div[draggable]') as HTMLElement;
    const dataTransfer = {
      setData: vi.fn(),
      effectAllowed: '',
      dropEffect: '',
    };

    // 按住把手但未发起拖拽即松开：armed 解除，随后的 dragStart 被阻止，
    // 落到其他行上也不会触发重排
    fireEvent.pointerDown(pluginHandle);
    fireEvent.pointerUp(pluginHandle);
    fireEvent.dragStart(pluginRow, { dataTransfer });
    fireEvent.drop(firstRow, { dataTransfer });

    expect(setRepositoryCardActions).not.toHaveBeenCalled();
  });

  it('resets actions including enabled plugin actions', async () => {
    const user = userEvent.setup();
    state.repositoryCardActions = [
      { id: 'plugin:com.example.insights:view-insights', visible: true },
      ...DEFAULT_REPOSITORY_CARD_ACTIONS,
    ];
    renderComponent();

    const resetBtn = screen.getByRole('button', { name: '恢复默认按钮排列' });
    await user.click(resetBtn);

    expect(setRepositoryCardActions).toHaveBeenCalledWith([
      ...DEFAULT_REPOSITORY_CARD_ACTIONS.map((item) => ({ ...item })),
      { id: 'plugin:com.example.insights:view-insights', visible: false },
    ]);
  });

  it('preserves inactive plugin slots between built-in actions when toggling visibility', async () => {
    const user = userEvent.setup();
    state.repositoryCardActions = [
      DEFAULT_REPOSITORY_CARD_ACTIONS[0],
      { id: 'plugin:com.inactive.plugin:inactive-action', visible: false },
      ...DEFAULT_REPOSITORY_CARD_ACTIONS.slice(1),
    ];
    renderComponent();

    const switches = screen.getAllByRole('switch');
    await user.click(switches[1]);

    expect(setRepositoryCardActions).toHaveBeenCalled();
    const savedActions = setRepositoryCardActions.mock
      .calls[0][0] as RepositoryCardActionPreference[];
    expect(savedActions.map((action) => action.id)).toEqual([
      DEFAULT_REPOSITORY_CARD_ACTIONS[0].id,
      'plugin:com.inactive.plugin:inactive-action',
      ...DEFAULT_REPOSITORY_CARD_ACTIONS.slice(1).map((action) => action.id),
      'plugin:com.example.insights:view-insights',
    ]);
    expect(savedActions[2].visible).toBe(!DEFAULT_REPOSITORY_CARD_ACTIONS[1].visible);
  });

  it('backfills findSimilar and copyLink for legacy configs and supports toggling and reordering them', async () => {
    const user = userEvent.setup();
    state.repositoryCardActions = [
      { id: 'github', visible: true },
      { id: 'analyze', visible: true },
      { id: 'ask', visible: true },
      { id: 'subscribe', visible: false },
      { id: 'edit', visible: false },
      { id: 'releases', visible: false },
      { id: 'docs', visible: false },
    ];
    const { rerender } = renderComponent();

    const findSimilarSwitch = screen.getByRole('switch', { name: '显示查找同类仓库' });
    const copyLinkSwitch = screen.getByRole('switch', { name: '显示复制仓库链接' });
    expect(findSimilarSwitch).not.toBeChecked();
    expect(copyLinkSwitch).not.toBeChecked();

    await user.click(findSimilarSwitch);
    expect(setRepositoryCardActions).toHaveBeenCalledWith(
      expect.arrayContaining([
        { id: 'copyLink', visible: false },
        { id: 'findSimilar', visible: true },
      ]),
    );

    rerender(
      <RepositoryCardActionsSettings
        title="快捷操作设置"
        hint="调整按钮顺序"
        resetLabel="恢复默认按钮排列"
        moveUpLabel={(a) => `${a}上移`}
        moveDownLabel={(a) => `${a}下移`}
        visibilityLabel={(a) => `显示${a}`}
        dragHandleLabel={(a) => `拖拽${a}排序`}
      />,
    );

    await user.click(screen.getByRole('button', { name: '查找同类仓库上移' }));
    const reordered = setRepositoryCardActions.mock.calls.at(-1)?.[0] as
      RepositoryCardActionPreference[] | undefined;
    expect(reordered).toBeDefined();
    const findSimilarIndex = reordered!.findIndex((item) => item.id === 'findSimilar');
    const copyLinkIndex = reordered!.findIndex((item) => item.id === 'copyLink');
    expect(findSimilarIndex).toBeLessThan(copyLinkIndex);
  });
});

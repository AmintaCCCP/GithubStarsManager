import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StarSyncPanel } from './StarSyncPanel';
import { makeT } from '../../i18n/useT';

const mocks = vi.hoisted(() => {
  const state: Record<string, unknown> = {};
  return {
    state,
    useAppStore: (selector?: (s: Record<string, unknown>) => unknown) =>
      selector ? selector(state) : state,
    pushCategoriesToLists: vi.fn(),
    getAllCategories: vi.fn(
      () =>
        [] as Array<{
          id: string;
          name: string;
          icon: string;
          keywords: string[];
          isCustom?: boolean;
        }>,
    ),
  };
});

vi.mock('../../store/useAppStore', () => ({
  useAppStore: mocks.useAppStore,
  getAllCategories: mocks.getAllCategories,
  getOrderedCategories: () => mocks.getAllCategories(),
}));
vi.mock('../../features/settings/hooks/useStarSyncActions', () => ({
  useStarSyncActions: () => ({ pushCategoriesToLists: mocks.pushCategoriesToLists }),
}));

const t = makeT('zh', 'app');

describe('StarSyncPanel 推送入口', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAllCategories.mockReturnValue([]);
    Object.assign(mocks.state, {
      syncMode: 'stars',
      setSyncMode: vi.fn(),
      listsPush: { isRunning: false, total: 0, done: 0 },
      customCategories: [],
      hiddenDefaultCategoryIds: [],
      defaultCategoryOverrides: {},
      language: 'zh',
    });
  });

  it('点击「推送全部」不带参数调用（点击事件不能泄漏为 categoryIds）', async () => {
    render(<StarSyncPanel t={t} />);

    await userEvent.click(screen.getByRole('button', { name: '同步仓库分类到 GitHub list' }));

    expect(mocks.pushCategoriesToLists).toHaveBeenCalledTimes(1);
    expect(mocks.pushCategoriesToLists).toHaveBeenCalledWith();
  });

  it('确认选中分类时仅将剩余的分类 id 传给 hook（选择不能被静默扩大为全量）', async () => {
    mocks.getAllCategories.mockReturnValue([
      { id: 'a', name: '分类A', icon: '📦', keywords: [] },
      { id: 'b', name: '分类B', icon: '🧪', keywords: [], isCustom: true },
    ]);
    render(<StarSyncPanel t={t} />);

    await userEvent.click(screen.getByRole('button', { name: '推送所选分类…' }));
    await userEvent.click(screen.getByRole('checkbox', { name: /分类B/ }));
    await userEvent.click(screen.getByRole('button', { name: '推送选中的 1 个分类' }));

    expect(mocks.pushCategoriesToLists).toHaveBeenCalledTimes(1);
    expect(mocks.pushCategoriesToLists).toHaveBeenCalledWith(['a']);
  });

  it('renders accessible progressbar, milestone live status, and status/alert notices', () => {
    mocks.state.listsPush = {
      isRunning: true,
      total: 4,
      done: 2,
      currentLabel: 'Pushing Frontend',
    };
    const { rerender } = render(<StarSyncPanel t={t} />);

    const progressBar = screen.getByRole('progressbar');
    expect(progressBar).toHaveAttribute('aria-valuemin', '0');
    expect(progressBar).toHaveAttribute('aria-valuemax', '4');
    expect(progressBar).toHaveAttribute('aria-valuenow', '2');
    expect(screen.getByText('Pushing Frontend 2/4 (50%)')).toHaveAttribute('aria-live', 'polite');

    mocks.state.listsPush = {
      isRunning: false,
      total: 4,
      done: 4,
      message: 'Push completed',
    };
    rerender(<StarSyncPanel t={t} />);
    const statusRegions = screen.getAllByRole('status');
    expect(statusRegions.some((el) => el.textContent?.includes('Push completed'))).toBe(true);

    mocks.state.listsPush = {
      isRunning: false,
      total: 4,
      done: 1,
      error: 'Push failed',
    };
    rerender(<StarSyncPanel t={t} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Push failed');
  });
});

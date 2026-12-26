import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { CategorySidebar } from './CategorySidebar';
import { useAppStore } from '../store/useAppStore';
import { useRepositoryDragStore } from '../store/useRepositoryDragStore';
import type { Repository } from '../types';

vi.mock('./CategoryEditModal', () => ({
  CategoryEditModal: (props: {
    isOpen: boolean;
    onClose: () => void;
    category: unknown;
    isCreating: boolean;
  }) => {
    modalSpy.props = props;
    return props.isOpen ? <div data-testid="category-edit-modal" /> : null;
  },
}));

const modalSpy = vi.hoisted(() => ({
  props: null as null | {
    isOpen: boolean;
    onClose: () => void;
    category: unknown;
    isCreating: boolean;
  },
}));

vi.mock('../store/useAppStore', () => {
  const categories = [
    { id: 'all', name: '全部分类', icon: '📁', keywords: [] },
    { id: 'cat-b', name: '分类B', icon: '📦', keywords: [], isCustom: true },
    { id: 'cat-c', name: '分类C', icon: '🧪', keywords: [], isCustom: true },
  ];
  return {
    useAppStore: vi.fn(),
    getAllCategories: () => categories,
    getOrderedCategories: () => categories,
    sortCategoriesByOrder: (cats: { id: string }[]) => cats,
  };
});

vi.mock('../hooks/useDialog', () => ({
  useDialog: () => ({ toast: vi.fn(), confirm: vi.fn().mockResolvedValue(true) }),
}));

vi.mock('../features/repositories/hooks/useCategorySyncActions', () => ({
  useCategorySyncActions: () => ({ forceSyncToBackend: vi.fn().mockResolvedValue(undefined) }),
}));

const storeState = {
  customCategories: [] as unknown[],
  hiddenDefaultCategoryIds: [] as string[],
  defaultCategoryOverrides: {} as Record<string, string>,
  categoryOrder: [] as string[],
  collapsedSidebarCategoryCount: 6,
  categoryMatchMode: 'effective' as const,
  deleteCustomCategory: vi.fn(),
  hideDefaultCategory: vi.fn(),
  showDefaultCategory: vi.fn(),
  language: 'zh' as const,
  updateRepository: vi.fn(),
  isSidebarCollapsed: false,
  releaseSubscriptions: new Set<number>(),
  searchFilters: {},
  setSearchFilters: vi.fn(),
  lastSync: '2026-10-28T00:00:00.000Z',
};

const mockUseAppStore = vi.mocked(useAppStore);

const renderSidebar = (
  repositories: Repository[] = [],
  options?: {
    mobileOpen?: boolean;
    onMobileOpenChange?: (open: boolean) => void;
    onCategorySelect?: (category: string) => void;
  },
) => {
  const utils = render(
    <CategorySidebar
      repositories={repositories}
      selectedCategory="cat-b"
      onCategorySelect={options?.onCategorySelect ?? vi.fn()}
      mobileOpen={options?.mobileOpen}
      onMobileOpenChange={options?.onMobileOpenChange}
    />,
  );
  return utils;
};

const stubViewport = (width: number) => {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    value: width,
  });
};

const originalInnerWidth = window.innerWidth;

beforeEach(() => {
  vi.clearAllMocks();
  useRepositoryDragStore.getState().endDrag();
  storeState.isSidebarCollapsed = false;
  storeState.customCategories = [];
  mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
    selector ? selector(storeState) : storeState) as typeof useAppStore);
});

afterEach(() => {
  stubViewport(originalInnerWidth);
});

describe('CategorySidebar add-category placement (three layouts)', () => {
  it('移动端：侧栏收进左侧抽屉，打开后显示添加分类按钮并在选择后自动关闭', () => {
    stubViewport(768);
    const onCategorySelect = vi.fn();
    const onMobileOpenChange = vi.fn();

    renderSidebar([], { mobileOpen: false, onCategorySelect, onMobileOpenChange });
    expect(screen.queryByRole('dialog')).toBeNull();

    renderSidebar([], { mobileOpen: true, onCategorySelect, onMobileOpenChange });

    const dialog = screen.getByRole('dialog');
    const categoryRegion = within(dialog).getByRole('region', { name: '仓库分类' });
    const addButtons = within(categoryRegion).getAllByRole('button', { name: '添加分类' });
    expect(addButtons).toHaveLength(1);
    const collectionRow = addButtons[0].closest('.app-collection-row');
    expect(collectionRow).not.toBeNull();
    expect(within(collectionRow as HTMLElement).getByText('仓库分类')).toBeTruthy();
    expect(within(collectionRow as HTMLElement).getByText('2')).toBeTruthy();

    fireEvent.click(within(categoryRegion).getByRole('button', { name: /分类C/ }));
    expect(onCategorySelect).toHaveBeenCalledWith('cat-c');
    expect(onMobileOpenChange).toHaveBeenCalledWith(false);
  });

  it('桌面态：添加分类按钮唯一且位于分类集合操作行，不在顶部工具行', () => {
    stubViewport(1440);

    renderSidebar();

    const categoryRegion = screen.getByRole('region', { name: '分类' });
    const addButton = within(categoryRegion).getByRole('button', { name: '添加分类' });
    expect(within(categoryRegion).getAllByRole('button', { name: '添加分类' })).toHaveLength(1);

    const sidebar = screen.getByLabelText('仓库分类');
    const sidebarHead = sidebar.querySelector('.context-sidebar-head');
    expect(sidebarHead).not.toBeNull();
    expect((sidebarHead as HTMLElement).contains(addButton)).toBe(false);
    expect(screen.queryByRole('button', { name: '折叠侧栏' })).toBeNull();
    expect(screen.queryByRole('button', { name: '展开侧栏' })).toBeNull();

    const collectionRow = addButton.closest('.app-collection-row');
    expect(collectionRow).not.toBeNull();
    expect(within(collectionRow as HTMLElement).getByText('分类')).toBeTruthy();
    expect(within(collectionRow as HTMLElement).getByText('2')).toBeTruthy();
  });

  it('持久化的折叠状态不再改变桌面侧栏结构', () => {
    stubViewport(1440);
    storeState.isSidebarCollapsed = true;

    renderSidebar();

    const addButtons = screen.getAllByRole('button', { name: '添加分类' });
    expect(addButtons).toHaveLength(1);
    expect(addButtons[0].closest('.app-collection-row')).not.toBeNull();
    expect(screen.getByRole('button', { name: '分类B' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '折叠侧栏' })).toBeNull();
    expect(screen.queryByRole('button', { name: '展开侧栏' })).toBeNull();
  });

  it('点击添加分类进入原 handleAddCategory 路径', async () => {
    stubViewport(1440);

    renderSidebar();

    expect(modalSpy.props).toBeNull();
    expect(screen.queryByTestId('category-edit-modal')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '添加分类' }));

    expect(await screen.findByTestId('category-edit-modal')).toBeTruthy();
    expect(modalSpy.props).not.toBeNull();
    expect(modalSpy.props?.isOpen).toBe(true);
    expect(modalSpy.props?.isCreating).toBe(true);
    expect(modalSpy.props?.category).toBeNull();
  });
});

describe('CategorySidebar quick access', () => {
  it('routes subscribed and needs-review rows through the real search filters', () => {
    stubViewport(1440);

    renderSidebar();

    fireEvent.click(screen.getByRole('button', { name: /已订阅 Release/ }));
    expect(storeState.setSearchFilters).toHaveBeenCalledWith(
      expect.objectContaining({
        isSubscribed: true,
        isAnalyzed: undefined,
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: /待整理/ }));
    expect(storeState.setSearchFilters).toHaveBeenCalledWith(
      expect.objectContaining({
        isSubscribed: undefined,
        isAnalyzed: false,
      }),
    );
  });

  it('counts needs-review rows with the same predicate as the filter', () => {
    stubViewport(1440);
    const repositories = [
      { id: 1, full_name: 'owner/pending', analyzed_at: null, analysis_failed: false },
      {
        id: 2,
        full_name: 'owner/failed',
        analyzed_at: '2026-10-28T00:00:00.000Z',
        analysis_failed: true,
      },
    ] as Repository[];

    renderSidebar(repositories);

    const needsReviewButton = screen.getByRole('button', { name: /待整理/ });
    expect(within(needsReviewButton).getByText('1')).toBeInTheDocument();
  });

  it('truncates desktop quick-access labels and exposes full label text via title attributes', () => {
    stubViewport(1440);
    renderSidebar();

    const allButton = screen.getByRole('button', { name: /全部仓库/ });
    const subscribedButton = screen.getByRole('button', { name: /已订阅 Release/ });
    const needsReviewButton = screen.getByRole('button', { name: /待整理/ });

    expect(allButton).toHaveAttribute('title', '全部仓库');
    expect(subscribedButton).toHaveAttribute('title', '已订阅 Release');
    expect(needsReviewButton).toHaveAttribute('title', '待整理');

    expect(within(allButton).getByText('全部仓库').className).toContain('truncate');
    expect(within(subscribedButton).getByText('已订阅 Release').className).toContain('truncate');
    expect(within(needsReviewButton).getByText('待整理').className).toContain('truncate');
  });
});

describe('CategorySidebar category glyphs and persistent menu', () => {
  it('renders persisted emoji data through a Lucide glyph and opens edit modal via persistent row menu without fading count', async () => {
    const user = userEvent.setup();
    stubViewport(1440);

    storeState.customCategories = [
      { id: 'cat-b', name: '分类B', icon: '📦', keywords: [], isCustom: true },
    ];
    const repositories = [
      { id: 1, full_name: 'owner/repo-b', custom_category: '分类B', category_locked: true },
    ] as Repository[];

    renderSidebar(repositories);

    const categoryButton = screen.getByRole('button', { name: /^分类B\s*1$/ });
    expect(within(categoryButton).queryByText('📦')).not.toBeInTheDocument();
    expect(categoryButton.querySelector('svg.app-category-glyph')).not.toBeNull();

    // Count badge is always visible (no group-hover:opacity-0)
    const countSpan = within(categoryButton).getByText('1');
    expect(countSpan).toBeInTheDocument();
    expect(countSpan.className).not.toContain('group-hover:opacity-0');

    // Open persistent DropdownMenu for 分类B
    const menuTrigger = screen.getByRole('button', { name: '分类B 的操作' });
    expect(menuTrigger).toBeInTheDocument();
    await user.click(menuTrigger);

    const editMenuItem = await screen.findByRole('menuitem', { name: '编辑分类' });
    await user.click(editMenuItem);
    expect(modalSpy.props?.category).toEqual(expect.objectContaining({ id: 'cat-b', icon: '📦' }));
  });
});

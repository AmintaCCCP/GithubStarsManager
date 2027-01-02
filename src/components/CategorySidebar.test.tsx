import { act, fireEvent, render, screen, within } from '@testing-library/react';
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
  searchFilters: {} as Record<string, unknown>,
  setSearchFilters: vi.fn(),
  smartViews: [] as unknown[],
  activeSmartViewId: null as string | null,
  setActiveSmartViewId: vi.fn(),
  lastSync: '2026-10-28T00:00:00.000Z' as string | null,
};

const mockUseAppStore = vi.mocked(useAppStore);

const renderSidebar = (
  repositories: Repository[] = [],
  options?: {
    selectedCategory?: string;
    mobileOpen?: boolean;
    onMobileOpenChange?: (open: boolean) => void;
    onCategorySelect?: (category: string) => void;
    isAiSkillsActive?: boolean;
    onAiSkillsModeChange?: (active: boolean) => void;
  },
) => {
  const utils = render(
    <CategorySidebar
      repositories={repositories}
      selectedCategory={options?.selectedCategory ?? 'cat-b'}
      onCategorySelect={options?.onCategorySelect ?? vi.fn()}
      isAiSkillsActive={options?.isAiSkillsActive}
      onAiSkillsModeChange={options?.onAiSkillsModeChange}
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
  window.localStorage.removeItem('github-stars-sidebar-adoption-expanded');
  useRepositoryDragStore.getState().endDrag();
  storeState.isSidebarCollapsed = false;
  storeState.customCategories = [];
  storeState.searchFilters = {};
  storeState.smartViews = [];
  storeState.activeSmartViewId = null;
  storeState.lastSync = '2026-10-28T00:00:00.000Z';
  mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
    selector ? selector(storeState) : storeState) as typeof useAppStore);
});

afterEach(() => {
  window.localStorage.removeItem('github-stars-sidebar-adoption-expanded');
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

  it('keeps only 3 items in Quick Access and separates Adoption Status and Dedicated Workbench', () => {
    stubViewport(1440);
    const onAiSkillsModeChange = vi.fn();
    storeState.smartViews = [
      {
        id: 'sv-1',
        name: '活跃前端',
        icon: 'sparkles',
        categoryId: 'all',
        filters: {},
        createdAt: '2026-10-28T00:00:00.000Z',
        updatedAt: '2026-10-28T00:00:00.000Z',
      },
    ];

    renderSidebar([], { onAiSkillsModeChange });

    const quickAccessRegion = screen.getByRole('region', { name: '快速访问' });
    const quickAccessButtons = within(quickAccessRegion).getAllByRole('button');
    expect(quickAccessButtons).toHaveLength(3);
    expect(within(quickAccessRegion).getByRole('button', { name: /全部仓库/ })).toBeInTheDocument();
    expect(
      within(quickAccessRegion).getByRole('button', { name: /已订阅 Release/ }),
    ).toBeInTheDocument();
    expect(within(quickAccessRegion).getByRole('button', { name: /待整理/ })).toBeInTheDocument();
    expect(within(quickAccessRegion).queryByTestId('sidebar-workbench-ai-skills')).toBeNull();
    expect(within(quickAccessRegion).queryByTestId('sidebar-adoption-in_use')).toBeNull();

    // Verify top-to-bottom section ordering:
    // Quick Access -> Adoption Status -> Dedicated Workbench -> Smart Views -> Categories
    const sidebar = screen.getByLabelText('仓库分类');
    const sections = Array.from(sidebar.querySelectorAll('section')).map((el) =>
      el.getAttribute('aria-label'),
    );
    expect(sections).toEqual(['快速访问', '采纳状态', '专项工作台', '智能视图', '分类']);
  });
});

describe('CategorySidebar adoption status section', () => {
  it('renders adoption status filters with counts, toggles collapse with keyboard/click, and persists state', async () => {
    const user = userEvent.setup();
    stubViewport(1440);
    const onCategorySelect = vi.fn();
    const onAiSkillsModeChange = vi.fn();
    const repositories = [
      { id: 1, full_name: 'owner/prod-1', adoption_status: 'in_use' },
      { id: 2, full_name: 'owner/prod-2', adoption_status: 'in_use' },
      { id: 3, full_name: 'owner/eval-1', adoption_status: 'evaluating' },
      { id: 4, full_name: 'owner/inbox-1' },
    ] as Repository[];

    const { unmount } = renderSidebar(repositories, {
      onCategorySelect,
      onAiSkillsModeChange,
    });

    const adoptionRegion = screen.getByRole('region', { name: '采纳状态' });
    const toggleButton = within(adoptionRegion).getByRole('button', { name: '采纳状态' });
    expect(toggleButton).toHaveAttribute('aria-expanded', 'true');
    expect(toggleButton).toHaveAttribute('aria-controls', 'sidebar-adoption-status-list');

    const inUseButton = within(adoptionRegion).getByTestId('sidebar-adoption-in_use');
    const evaluatingButton = within(adoptionRegion).getByTestId('sidebar-adoption-evaluating');
    const inboxButton = within(adoptionRegion).getByTestId('sidebar-adoption-inbox');
    expect(within(inUseButton).getByText('2')).toBeInTheDocument();
    expect(within(evaluatingButton).getByText('1')).toBeInTheDocument();
    expect(within(inboxButton).getByText('1')).toBeInTheDocument();

    // Clicking an adoption filter dispatches adoptionStatuses filter and exits AI Skills mode
    await user.click(inUseButton);
    expect(storeState.setSearchFilters).toHaveBeenCalledWith(
      expect.objectContaining({
        adoptionStatuses: ['in_use'],
      }),
    );
    expect(onCategorySelect).toHaveBeenCalledWith('all');
    expect(onAiSkillsModeChange).toHaveBeenCalledWith(false);

    // Collapse via click and verify persistence and aria-controls cleanup
    await user.click(toggleButton);
    expect(toggleButton).toHaveAttribute('aria-expanded', 'false');
    expect(toggleButton).not.toHaveAttribute('aria-controls');
    expect(within(adoptionRegion).queryByTestId('sidebar-adoption-in_use')).toBeNull();
    expect(window.localStorage.getItem('github-stars-sidebar-adoption-expanded')).toBe('false');

    // Remount and verify persisted collapsed state is restored
    unmount();
    renderSidebar(repositories, { onCategorySelect, onAiSkillsModeChange });
    const remountedRegion = screen.getByRole('region', { name: '采纳状态' });
    const remountedToggle = within(remountedRegion).getByRole('button', { name: '采纳状态' });
    expect(remountedToggle).toHaveAttribute('aria-expanded', 'false');
    expect(remountedToggle).not.toHaveAttribute('aria-controls');
    expect(within(remountedRegion).queryByTestId('sidebar-adoption-in_use')).toBeNull();

    // Keyboard interaction (Enter) expands the section and updates persistence
    remountedToggle.focus();
    await user.keyboard('{Enter}');
    expect(remountedToggle).toHaveAttribute('aria-expanded', 'true');
    expect(remountedToggle).toHaveAttribute('aria-controls', 'sidebar-adoption-status-list');
    expect(within(remountedRegion).getByTestId('sidebar-adoption-in_use')).toBeInTheDocument();
    expect(window.localStorage.getItem('github-stars-sidebar-adoption-expanded')).toBe('true');

    // Keyboard interaction (Space) collapses and re-expands the section
    await user.keyboard(' ');
    expect(remountedToggle).toHaveAttribute('aria-expanded', 'false');
    expect(remountedToggle).not.toHaveAttribute('aria-controls');
    expect(within(remountedRegion).queryByTestId('sidebar-adoption-in_use')).toBeNull();
    expect(window.localStorage.getItem('github-stars-sidebar-adoption-expanded')).toBe('false');

    await user.keyboard(' ');
    expect(remountedToggle).toHaveAttribute('aria-expanded', 'true');
    expect(remountedToggle).toHaveAttribute('aria-controls', 'sidebar-adoption-status-list');
    expect(within(remountedRegion).getByTestId('sidebar-adoption-in_use')).toBeInTheDocument();
    expect(window.localStorage.getItem('github-stars-sidebar-adoption-expanded')).toBe('true');
  });

  it('uses a visible dot color class for inbox status and non-shrinking sidebar separators', () => {
    stubViewport(1440);
    renderSidebar([], { onAiSkillsModeChange: vi.fn() });

    const inboxButton = screen.getByTestId('sidebar-adoption-inbox');
    const inboxDot = inboxButton.querySelector('span[aria-hidden="true"]');
    expect(inboxDot).not.toBeNull();
    expect(inboxDot?.className).toContain('bg-muted-foreground');
    expect(inboxDot?.className).not.toContain('bg-tertiary');

    const sidebar = screen.getByLabelText('仓库分类');
    const separators = Array.from(sidebar.querySelectorAll('.bg-separator'));
    expect(separators.length).toBeGreaterThanOrEqual(3);
    for (const separator of separators) {
      expect(separator.className).toContain('shrink-0');
    }
  });

  it('falls back safely to expanded state when localStorage throws or stores an invalid value', async () => {
    const user = userEvent.setup();
    stubViewport(1440);

    // Invalid stored value falls back to expanded
    window.localStorage.setItem('github-stars-sidebar-adoption-expanded', 'invalid');
    const { unmount } = renderSidebar();
    const initialToggle = within(screen.getByRole('region', { name: '采纳状态' })).getByRole(
      'button',
      { name: '采纳状态' },
    );
    expect(initialToggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('sidebar-adoption-in_use')).toBeInTheDocument();
    unmount();

    // localStorage.getItem and setItem throwing do not crash render or toggle
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage read blocked');
    });
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage write blocked');
    });

    try {
      renderSidebar();
      const toggle = within(screen.getByRole('region', { name: '采纳状态' })).getByRole('button', {
        name: '采纳状态',
      });
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      await user.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(toggle).not.toHaveAttribute('aria-controls');
    } finally {
      getItemSpy.mockRestore();
      setItemSpy.mockRestore();
    }
  });
});

describe('CategorySidebar dedicated workbench section', () => {
  it('renders AI Skills with ChevronRight signifier, activates workbench, and preserves active highlight', async () => {
    const user = userEvent.setup();
    stubViewport(1440);
    const onAiSkillsModeChange = vi.fn();

    const { rerender } = renderSidebar([], {
      isAiSkillsActive: false,
      onAiSkillsModeChange,
    });

    const workbenchRegion = screen.getByRole('region', { name: '专项工作台' });
    const aiSkillsButton = within(workbenchRegion).getByTestId('sidebar-workbench-ai-skills');
    expect(aiSkillsButton).toHaveAttribute('aria-pressed', 'false');
    expect(
      within(aiSkillsButton).getByTestId('sidebar-workbench-ai-skills-chevron'),
    ).toBeInTheDocument();

    await user.click(aiSkillsButton);
    expect(onAiSkillsModeChange).toHaveBeenCalledWith(true);

    rerender(
      <CategorySidebar
        repositories={[]}
        selectedCategory="cat-b"
        onCategorySelect={vi.fn()}
        isAiSkillsActive={true}
        onAiSkillsModeChange={onAiSkillsModeChange}
      />,
    );

    const activeAiSkillsButton = screen.getByTestId('sidebar-workbench-ai-skills');
    expect(activeAiSkillsButton).toHaveAttribute('aria-pressed', 'true');
    expect(activeAiSkillsButton.className).toContain('bg-fill-selected!');
    // Category row should not stay highlighted while AI Skills workbench is active
    expect(screen.getByRole('button', { name: '分类B' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('keeps smart view items unpressed and unhighlighted when AI Skills workbench is active', () => {
    stubViewport(1440);
    storeState.smartViews = [
      {
        id: 'sv-1',
        name: '活跃前端',
        icon: 'sparkles',
        categoryId: 'all',
        filters: {},
        createdAt: '2026-10-28T00:00:00.000Z',
        updatedAt: '2026-10-28T00:00:00.000Z',
      },
    ];
    storeState.activeSmartViewId = 'sv-1';

    renderSidebar([], {
      isAiSkillsActive: true,
      onAiSkillsModeChange: vi.fn(),
    });

    expect(screen.getByTestId('sidebar-workbench-ai-skills')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const smartViewButton = screen.getByRole('button', { name: /^活跃前端\s*0$/ });
    expect(smartViewButton).toHaveAttribute('aria-pressed', 'false');
    expect(smartViewButton.closest('div')?.className).not.toContain('bg-fill-selected');
  });

  it('omits the dedicated workbench section and avoids adjacent duplicate separators when onAiSkillsModeChange is not provided', () => {
    stubViewport(1440);
    renderSidebar([], { onAiSkillsModeChange: undefined });

    expect(screen.queryByTestId('sidebar-section-dedicated-workbench')).toBeNull();

    const sidebar = screen.getByLabelText('仓库分类');
    const body = sidebar.querySelector('.context-sidebar-body');
    expect(body).not.toBeNull();
    const children = Array.from((body as HTMLElement).children);
    for (let i = 1; i < children.length; i++) {
      const prevIsSeparator = children[i - 1].classList.contains('bg-separator');
      const currIsSeparator = children[i].classList.contains('bg-separator');
      expect(prevIsSeparator && currIsSeparator).toBe(false);
    }
  });

  it('does not highlight a category in the mobile drawer while AI Skills or a smart view is active', () => {
    stubViewport(768);
    const { unmount } = renderSidebar([], {
      selectedCategory: 'cat-b',
      mobileOpen: true,
      isAiSkillsActive: true,
      onAiSkillsModeChange: vi.fn(),
    });

    const aiSkillsDialog = screen.getByRole('dialog');
    expect(within(aiSkillsDialog).getByRole('button', { name: /分类B/ })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    unmount();

    storeState.activeSmartViewId = 'sv-1';
    renderSidebar([], { selectedCategory: 'cat-b', mobileOpen: true });
    const smartViewDialog = screen.getByRole('dialog');
    expect(within(smartViewDialog).getByRole('button', { name: /分类B/ })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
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

describe('CategorySidebar adoption mutual exclusion and active repository counts', () => {
  it('clears adoptionStatuses when clicking a category and keeps only one sidebar item pressed', async () => {
    const user = userEvent.setup();
    stubViewport(1440);

    storeState.customCategories = [
      { id: 'cat-b', name: '分类B', icon: '📦', keywords: [], isCustom: true },
    ];
    storeState.searchFilters = {
      ...storeState.searchFilters,
      adoptionStatuses: ['in_use'],
    };
    const repositories = [
      {
        id: 1,
        full_name: 'owner/repo-b',
        custom_category: '分类B',
        category_locked: true,
        adoption_status: 'in_use',
      },
    ] as Repository[];

    const onCategorySelect = vi.fn();
    const { unmount } = renderSidebar(repositories, {
      selectedCategory: 'all',
      onCategorySelect,
    });

    const inUseButton = screen.getByTestId('sidebar-adoption-in_use');
    expect(inUseButton).toHaveAttribute('aria-pressed', 'true');

    const categoryButton = screen.getByRole('button', { name: /^分类B\s*1$/ });
    expect(categoryButton).toHaveAttribute('aria-pressed', 'false');

    await user.click(categoryButton);

    expect(storeState.setSearchFilters).toHaveBeenCalledWith(
      expect.objectContaining({ adoptionStatuses: [] }),
    );
    expect(onCategorySelect).toHaveBeenCalledWith('cat-b');

    // Simulate store reflecting cleared adoptionStatuses and new selectedCategory
    storeState.searchFilters = {
      ...storeState.searchFilters,
      adoptionStatuses: [],
    };
    unmount();
    renderSidebar(repositories, {
      selectedCategory: 'cat-b',
      onCategorySelect,
    });

    const pressedButtons = screen
      .getAllByRole('button')
      .filter((btn) => btn.getAttribute('aria-pressed') === 'true');
    expect(pressedButtons).toHaveLength(1);
    expect(pressedButtons[0]).toBe(screen.getByRole('button', { name: /^分类B\s*1$/ }));
  });

  it('does not double-highlight adoption quick view when a category is selected alongside an adoption filter', () => {
    stubViewport(1440);

    storeState.customCategories = [
      { id: 'cat-b', name: '分类B', icon: '📦', keywords: [], isCustom: true },
    ];
    storeState.searchFilters = {
      ...storeState.searchFilters,
      adoptionStatuses: ['evaluating'],
    };

    renderSidebar([], { selectedCategory: 'cat-b' });

    expect(screen.getByTestId('sidebar-adoption-evaluating')).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(screen.getByRole('button', { name: /^分类B$/ })).toHaveAttribute('aria-pressed', 'true');

    const pressedButtons = screen
      .getAllByRole('button')
      .filter((btn) => btn.getAttribute('aria-pressed') === 'true');
    expect(pressedButtons).toHaveLength(1);
  });

  it('excludes tombstoned and unstarred repositories from top All Repositories badge and omits footer repo count', () => {
    stubViewport(1440);

    const repositories = [
      { id: 1, full_name: 'owner/active-1', adoption_status: 'in_use' },
      { id: 2, full_name: 'owner/active-2', adoption_status: 'inbox' },
      {
        id: 3,
        full_name: 'owner/tombstoned-unstarred',
        adoption_status: 'in_use',
        star_status: 'local_archived_unstarred',
      },
      {
        id: 4,
        full_name: 'owner/tombstoned-missing',
        adoption_status: 'inbox',
        star_status: 'missing_remote',
      },
    ] as Repository[];

    renderSidebar(repositories, { selectedCategory: 'all' });

    const allButton = screen.getByRole('button', { name: /全部仓库/ });
    expect(within(allButton).getByText('2')).toBeInTheDocument();
    expect(within(allButton).queryByText('3')).not.toBeInTheDocument();
    expect(within(allButton).queryByText('4')).not.toBeInTheDocument();

    const sidebar = screen.getByLabelText('仓库分类');
    const footer = sidebar.querySelector('.context-sidebar-foot') as HTMLElement;
    expect(footer).not.toBeNull();
    expect(within(footer).queryByText(/个仓库/)).not.toBeInTheDocument();
    expect(screen.queryByText('2 个仓库')).not.toBeInTheDocument();
  });
});

describe('CategorySidebar footer last-synced display', () => {
  it('renders synced status and formatted last-synced time without duplicate repo count inside the desktop sidebar footer', () => {
    stubViewport(1440);
    storeState.lastSync = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const repositories = [
      { id: 1, full_name: 'owner/active-1' },
      { id: 2, full_name: 'owner/active-2' },
    ] as Repository[];

    renderSidebar(repositories);

    const sidebar = screen.getByLabelText('仓库分类');
    const footer = sidebar.querySelector('.context-sidebar-foot') as HTMLElement;
    expect(footer).not.toBeNull();
    expect(within(footer).getByText('星标已同步')).toBeInTheDocument();

    const lastSyncRow = within(footer).getByTestId('sidebar-last-sync');
    expect(within(lastSyncRow).getByText('最近更新时间')).toBeInTheDocument();
    expect(within(lastSyncRow).getByText('2小时前')).toBeInTheDocument();
    expect(lastSyncRow).not.toHaveAttribute('title');
    expect(lastSyncRow).toHaveAttribute('tabindex', '0');
    expect(lastSyncRow.getAttribute('aria-label')).toContain('最近更新时间:');

    expect(footer.querySelectorAll('.app-side-foot-meta')).toHaveLength(1);
    expect(within(footer).queryByText(/个仓库/)).not.toBeInTheDocument();
  });

  it('shows just-now for recent syncs and never when lastSync is null without rendering repo count', () => {
    stubViewport(1440);
    storeState.lastSync = new Date().toISOString();
    const repositories = [{ id: 1, full_name: 'owner/active-1' }] as Repository[];

    const { unmount } = renderSidebar(repositories);
    const recentSidebar = screen.getByLabelText('仓库分类');
    const recentFooter = recentSidebar.querySelector('.context-sidebar-foot') as HTMLElement;
    const recentRow = within(recentFooter).getByTestId('sidebar-last-sync');
    expect(within(recentRow).getByText('刚刚')).toBeInTheDocument();
    expect(within(recentFooter).getByText('星标已同步')).toBeInTheDocument();
    expect(within(recentFooter).queryByText(/个仓库/)).not.toBeInTheDocument();

    unmount();
    storeState.lastSync = null;
    renderSidebar(repositories);

    const neverSidebar = screen.getByLabelText('仓库分类');
    const neverFooter = neverSidebar.querySelector('.context-sidebar-foot') as HTMLElement;
    const neverRow = within(neverFooter).getByTestId('sidebar-last-sync');
    expect(within(neverRow).getByText('从未同步')).toBeInTheDocument();
    expect(neverRow).not.toHaveAttribute('title');
    expect(neverRow).toHaveAttribute('tabindex', '0');
    expect(neverRow).toHaveAttribute('aria-label', '最近更新时间: 从未同步');
    expect(within(neverFooter).queryByText('星标已同步')).not.toBeInTheDocument();
    expect(within(neverFooter).queryByText(/个仓库/)).not.toBeInTheDocument();
  });

  it('preserves footer last-synced display, truncation classes, and accessible tooltip when isSidebarCollapsed is true', () => {
    stubViewport(1440);
    storeState.isSidebarCollapsed = true;
    storeState.lastSync = '2026-10-28T00:00:00.000Z';

    renderSidebar();

    const sidebar = screen.getByLabelText('仓库分类');
    const footer = sidebar.querySelector('.context-sidebar-foot') as HTMLElement;
    const lastSyncRow = within(footer).getByTestId('sidebar-last-sync');
    expect(lastSyncRow).toHaveClass('min-w-0');
    expect(within(lastSyncRow).getByText('最近更新时间')).toHaveClass('truncate');
    expect(lastSyncRow).not.toHaveAttribute('title');
    expect(lastSyncRow).toHaveAttribute('tabindex', '0');
    expect(lastSyncRow.getAttribute('aria-label')).toContain('最近更新时间:');
    expect(within(footer).getByText('星标已同步')).toBeInTheDocument();
    expect(within(footer).queryByText(/个仓库/)).not.toBeInTheDocument();
  });

  it('shows Radix Tooltip with full sync time on keyboard focus without native title', async () => {
    stubViewport(1440);
    storeState.lastSync = '2026-10-28T00:00:00.000Z';

    renderSidebar();
    const lastSyncRow = screen.getByTestId('sidebar-last-sync');
    expect(lastSyncRow).not.toHaveAttribute('title');

    fireEvent.focus(lastSyncRow);
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip).toHaveTextContent('最近更新时间');
  });

  it('automatically refreshes relative last-synced time over 60 minutes and clears timer on unmount', () => {
    vi.useFakeTimers();
    try {
      const baseTime = new Date('2026-10-28T10:00:00.000Z');
      vi.setSystemTime(baseTime);
      stubViewport(1440);
      storeState.lastSync = baseTime.toISOString();

      const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');
      const { unmount } = renderSidebar();

      const lastSyncRow = screen.getByTestId('sidebar-last-sync');
      expect(within(lastSyncRow).getByText('刚刚')).toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(60 * 60 * 1000);
      });
      expect(within(lastSyncRow).getByText('1小时前')).toBeInTheDocument();

      unmount();
      expect(clearIntervalSpy).toHaveBeenCalled();
      clearIntervalSpy.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders collapsed adoption filter indicator only when adoption section is collapsed and active', () => {
    stubViewport(1440);
    storeState.searchFilters = {
      ...storeState.searchFilters,
      adoptionStatuses: ['in_use'],
    };

    const repositories = [
      { id: 1, full_name: 'owner/active-1', adoption_status: 'in_use' },
    ] as Repository[];

    renderSidebar(repositories, { selectedCategory: 'all' });

    const adoptionSection = screen.getByTestId('sidebar-section-adoption-status');
    const toggleBtn = within(adoptionSection).getByRole('button', { name: /采纳状态/ });

    // Default expanded state -> no collapsed indicator
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');
    expect(within(toggleBtn).queryByTestId('sidebar-adoption-collapsed-indicator')).toBeNull();

    // Collapsing shows the active filter indicator with status dot & label
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');
    const indicator = within(toggleBtn).getByTestId('sidebar-adoption-collapsed-indicator');
    expect(indicator).toBeInTheDocument();
    expect(indicator).toHaveTextContent('生产在用');

    // Expanding again hides the collapsed indicator
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');
    expect(within(toggleBtn).queryByTestId('sidebar-adoption-collapsed-indicator')).toBeNull();
  });
});

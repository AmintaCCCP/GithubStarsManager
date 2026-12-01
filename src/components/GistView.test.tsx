import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GistView } from './GistView';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { useAppStore } from '../store/useAppStore';
import type { Gist, GistCategoryId, GistSearchFilters } from '../types';

vi.mock('../store/useAppStore', () => ({
  useAppStore: vi.fn(),
}));

vi.mock('../hooks/useDialog', () => ({
  useDialog: () => ({
    toast: vi.fn(),
    confirm: vi.fn(),
  }),
}));

vi.mock('../services/autoSync', () => ({
  forceSyncToBackend: vi.fn(),
}));

vi.mock('../services/githubApiFactory', () => ({
  createGitHubApiService: () => ({
    getAllGists: vi.fn().mockResolvedValue([]),
    getAllStarredGists: vi.fn().mockResolvedValue([]),
  }),
}));

vi.mock('./GistCard', () => ({
  GistCard: ({ gist }: { gist: Gist }) => <div data-testid={`gist-card-${gist.id}`}>{gist.description}</div>,
}));

vi.mock('./GistDetailModal', () => ({
  GistDetailModal: () => null,
}));

vi.mock('./GistEditorModal', () => ({
  GistEditorModal: () => null,
}));

const sampleGist: Gist = {
  id: 'gist-1',
  description: 'Sample gist',
  public: true,
  html_url: 'https://gist.github.com/tamina/gist-1',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  comments: 0,
  owner: {
    login: 'tamina',
    avatar_url: 'https://github.com/tamina.png',
  },
  files: {
    'index.ts': {
      filename: 'index.ts',
      type: 'text/plain',
      language: 'TypeScript',
      size: 20,
      content: 'export const ok = true;',
    },
  },
};

const createStoreState = () => {
  const filters: GistSearchFilters = {
    query: '',
    sortBy: 'updated',
    sortOrder: 'desc',
    isAnalyzed: undefined,
  };
  return {
    user: { id: 1, login: 'tamina', name: 'Tamina', avatar_url: 'https://github.com/tamina.png', email: null },
    githubToken: 'token',
    gists: [sampleGist],
    starredGists: [] as Gist[],
    gistSearchFilters: filters,
    gistSearchResults: [sampleGist],
    selectedGistCategory: 'all' as GistCategoryId,
    aiConfigs: [],
    activeAIConfig: null,
    language: 'zh' as const,
    analyzingGistIds: new Set<string>(),
    setGists: vi.fn(),
    setStarredGists: vi.fn(),
    updateGist: vi.fn(),
    deleteGist: vi.fn(),
    setGistSearchFilters: vi.fn(),
    setGistSearchResults: vi.fn(),
    setSelectedGistCategory: vi.fn(),
    setAnalyzingGist: vi.fn(),
  };
};

let storeState = createStoreState();
const mockUseAppStore = vi.mocked(useAppStore);

describe('GistView sort dropdown', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeState = createStoreState();
    mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
      (selector ? selector(storeState) : storeState)) as unknown as typeof useAppStore);
    (mockUseAppStore as unknown as { getState: () => typeof storeState }).getState = () => storeState;
  });

  it('renders a left-aligned, unified sort dropdown trigger inside the gist toolbar', () => {
    render(<GistView />);

    const trigger = screen.getByRole('button', { name: 'Gist 排序方式' });
    expect(trigger).toHaveClass(
      'h-control',
      'w-40',
      'justify-between!',
      'text-left!',
      'rounded-md',
      'border',
      'border-default',
      'bg-sunken',
      'hover:border-alpha-strong',
      'font-medium',
    );
    expect(trigger.closest('.app-page-toolbar')).not.toBeNull();

    const label = trigger.querySelector('span');
    expect(label).not.toBeNull();
    expect(label).toHaveTextContent('按更新时间');
    expect(label).toHaveClass('text-left');
    expect(trigger.querySelector('svg')).toHaveClass('text-tertiary');
  });

  it('highlights the active option and updates sortBy when selecting another sort option', async () => {
    const user = userEvent.setup();
    render(<GistView />);

    const trigger = screen.getByRole('button', { name: 'Gist 排序方式' });
    await user.click(trigger);

    const activeItem = await screen.findByRole('menuitemradio', { name: '按更新时间' });
    expect(activeItem).toHaveAttribute('aria-checked', 'true');
    expect(activeItem).toHaveClass('bg-fill-selected', 'text-foreground', 'font-medium');

    const nameItem = screen.getByRole('menuitemradio', { name: '按名称' });
    expect(nameItem).toHaveAttribute('aria-checked', 'false');
    await user.click(nameItem);

    expect(storeState.setGistSearchFilters).toHaveBeenCalledWith({ sortBy: 'name' });
  });
});

describe('SelectTrigger alignment', () => {
  it('applies left alignment classes so Radix Select buttons do not inherit UA centered text', () => {
    render(
      <Select defaultValue="updated">
        <SelectTrigger aria-label="Sort">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="updated">Updated</SelectItem>
        </SelectContent>
      </Select>,
    );

    const trigger = screen.getByRole('combobox', { name: 'Sort' });
    expect(trigger).toHaveClass('justify-between', 'text-left', '[&>span]:text-left');
  });
});

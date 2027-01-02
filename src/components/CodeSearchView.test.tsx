import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectLabelInAccessibleName } from '../test/accessibleNameHelpers';
import { CodeSearchView } from './CodeSearchView';
import { useAppStore } from '../store/useAppStore';
import { searchGrepApp, type GrepSearchResult } from '../services/grepAppService';
import type { Repository } from '../types';

vi.mock('../store/useAppStore', () => ({
  useAppStore: vi.fn(),
}));

vi.mock('../services/grepAppService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/grepAppService')>();
  return { ...actual, searchGrepApp: vi.fn() };
});

const mockedSearch = vi.mocked(searchGrepApp);
const mockedStore = vi.mocked(useAppStore);

const createRepository = (overrides: Partial<Repository>): Repository => ({
  id: 1,
  name: 'react',
  full_name: 'facebook/react',
  description: null,
  html_url: 'https://github.com/facebook/react',
  stargazers_count: 1000,
  forks_count: 100,
  forks: 100,
  language: 'TypeScript',
  created_at: '2024-01-01T00:00:00Z',
  updated_at: '2024-01-02T00:00:00Z',
  pushed_at: '2024-01-03T00:00:00Z',
  owner: { login: 'facebook', avatar_url: 'https://example.com/a.png' },
  topics: [],
  ...overrides,
});

const mockResult: GrepSearchResult = {
  total: 2,
  repoFacets: [
    { val: 'facebook/react', count: 1 },
    { val: 'other/repo', count: 1 },
  ],
  pathFacets: [{ val: 'src/', count: 2 }],
  langFacets: [{ val: 'TypeScript', count: 2 }],
  hits: [
    {
      repo: 'facebook/react',
      branch: 'main',
      path: 'src/index.ts',
      language: 'TypeScript',
      totalMatches: '3',
      snippetHtml: '<pre><mark>hello</mark></pre>',
    },
    {
      repo: 'other/repo',
      branch: 'main',
      path: 'a file with spaces.ts',
      language: 'TypeScript',
      totalMatches: '1',
      snippetHtml: '<pre>world</pre>',
    },
  ],
};

describe('CodeSearchView', () => {
  beforeEach(() => {
    mockedStore.mockImplementation(((selector: (s: unknown) => unknown) =>
      selector({
        repositories: [createRepository({})],
        language: 'zh',
      })) as unknown as typeof useAppStore);
    mockedSearch.mockResolvedValue(mockResult);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('renders the idle empty state without fetching', () => {
    render(<CodeSearchView />);
    expect(screen.getByText('代码搜索')).toBeInTheDocument();
    expect(mockedSearch).not.toHaveBeenCalled();
  });

  it('does not search for queries shorter than 2 chars', async () => {
    render(<CodeSearchView />);
    fireEvent.change(screen.getByLabelText('代码搜索关键词'), { target: { value: 'a' } });
    await new Promise((resolve) => setTimeout(resolve, 650));
    expect(mockedSearch).not.toHaveBeenCalled();
  });

  it('debounces input and renders hits with encoded file links', async () => {
    render(<CodeSearchView />);
    fireEvent.change(screen.getByLabelText('代码搜索关键词'), { target: { value: 'hello' } });
    expect(mockedSearch).not.toHaveBeenCalled();
    await waitFor(() => expect(mockedSearch).toHaveBeenCalledTimes(1));
    expect(mockedSearch).toHaveBeenCalledWith(
      expect.objectContaining({ q: 'hello', mode: 'fuzzy', page: 1 }),
      expect.anything(),
    );
    expect(await screen.findByRole('link', { name: 'facebook/react' })).toBeInTheDocument();
    // 路径含空格需做分段编码
    const fileLink = await screen.findByText('a file with spaces.ts');
    expect(fileLink.getAttribute('href')).toContain('a%20file%20with%20spaces.ts');
    // 已收藏仓库打出 Starred 徽章
    expect(screen.getByText('已收藏')).toBeInTheDocument();
  });

  it('starred-only switch filters out non-starred hits', async () => {
    render(<CodeSearchView />);
    fireEvent.change(screen.getByLabelText('代码搜索关键词'), { target: { value: 'hello' } });
    await screen.findByRole('link', { name: 'other/repo' });
    fireEvent.click(screen.getByLabelText('只显示我收藏的仓库'));
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: 'other/repo' })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('link', { name: 'facebook/react' })).toBeInTheDocument();
  });

  it('facet selection re-searches with f.* params', async () => {
    render(<CodeSearchView />);
    fireEvent.change(screen.getByLabelText('代码搜索关键词'), { target: { value: 'hello' } });
    await screen.findByRole('link', { name: 'facebook/react' });
    fireEvent.click(screen.getByTitle('TypeScript (2)'));
    await waitFor(() => expect(mockedSearch).toHaveBeenCalledTimes(2));
    expect(mockedSearch).toHaveBeenLastCalledWith(
      expect.objectContaining({ langs: ['TypeScript'] }),
      expect.anything(),
    );
  });

  it('shows mutually exclusive error panel on rate limit, clears stale hits/facets, and keeps active filter chips', async () => {
    render(<CodeSearchView />);
    fireEvent.change(screen.getByLabelText('代码搜索关键词'), { target: { value: 'hello' } });
    await screen.findByRole('link', { name: 'facebook/react' });
    const rateLimit = new Error('limited');
    (rateLimit as { status?: number }).status = 429;
    mockedSearch.mockRejectedValueOnce(rateLimit);
    fireEvent.click(screen.getByTitle('TypeScript (2)'));
    await screen.findByText(/限流/);

    // Stale hits and dynamic facets are cleared while persistent active filters and recovery actions stay visible
    expect(screen.getByTestId('code-search-error-state')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'facebook/react' })).not.toBeInTheDocument();
    expect(screen.queryByTitle('TypeScript (2)')).not.toBeInTheDocument();
    expect(screen.getByTestId('code-search-active-filters')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '清空分面筛选' })).toBeInTheDocument();
  });

  it('supports / and scoped Escape search shortcuts (leaving Ctrl+K for command palette)', () => {
    render(<CodeSearchView />);
    const input = screen.getByLabelText('代码搜索关键词') as HTMLInputElement;

    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
    expect(document.activeElement).not.toBe(input);

    fireEvent.keyDown(document, { key: '/' });
    expect(document.activeElement).toBe(input);

    fireEvent.change(input, { target: { value: 'hello' } });
    expect(input.value).toBe('hello');

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input.value).toBe('');

    // Second Escape on empty input blurs it
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(document.activeElement).not.toBe(input);

    fireEvent.keyDown(document, { key: '/' });
    expect(document.activeElement).toBe(input);
  });

  it('keeps active facet bar visible on zero results and allows one-click facet clearing to recover', async () => {
    render(<CodeSearchView />);
    const input = screen.getByLabelText('代码搜索关键词');

    fireEvent.change(input, { target: { value: 'useEffect' } });
    await screen.findByRole('link', { name: 'facebook/react' });

    // Select both a repository and a language facet
    fireEvent.click(screen.getByTitle('facebook/react (1)'));
    fireEvent.click(screen.getByTitle('TypeScript (2)'));
    await waitFor(() => expect(mockedSearch).toHaveBeenCalledTimes(2));

    // Change query to something that returns zero hits and empty facets
    mockedSearch.mockResolvedValueOnce({
      total: 0,
      repoFacets: [],
      pathFacets: [],
      langFacets: [],
      hits: [],
    });
    fireEvent.change(input, { target: { value: 'debounceSearch' } });

    await screen.findByText(/当前已生效 2 项分面筛选/);

    // Persistent active filters bar remains visible with both chips and Clear filters
    const activeBar = screen.getByTestId('code-search-active-filters');
    expect(activeBar).toBeInTheDocument();
    const repoChipBtn = screen.getByRole('button', {
      name: '仓库: facebook/react, 移除仓库筛选：facebook/react',
    });
    const langChipBtn = screen.getByRole('button', {
      name: '语言: TypeScript, 移除语言筛选：TypeScript',
    });
    expect(repoChipBtn).toBeInTheDocument();
    expect(langChipBtn).toBeInTheDocument();
    expectLabelInAccessibleName(repoChipBtn, '仓库: facebook/react');
    expectLabelInAccessibleName(langChipBtn, '语言: TypeScript');
    expect(screen.getByRole('button', { name: '清空筛选' })).toBeInTheDocument();

    // Clicking "清空分面筛选" in the empty state clears all facets and re-searches
    mockedSearch.mockResolvedValueOnce(mockResult);
    fireEvent.click(screen.getByRole('button', { name: '清空分面筛选' }));

    await waitFor(() =>
      expect(mockedSearch).toHaveBeenLastCalledWith(
        expect.objectContaining({
          q: 'debounceSearch',
          langs: [],
          repos: [],
          paths: [],
        }),
        expect.anything(),
      ),
    );
    expect(screen.queryByTestId('code-search-active-filters')).not.toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'facebook/react' })).toBeInTheDocument();
  });

  it('allows removing a single active facet chip during zero results and automatically re-searches', async () => {
    render(<CodeSearchView />);
    const input = screen.getByLabelText('代码搜索关键词');

    fireEvent.change(input, { target: { value: 'useEffect' } });
    await screen.findByRole('link', { name: 'facebook/react' });

    fireEvent.click(screen.getByTitle('facebook/react (1)'));
    fireEvent.click(screen.getByTitle('TypeScript (2)'));
    await waitFor(() => expect(mockedSearch).toHaveBeenCalledTimes(2));

    mockedSearch.mockResolvedValueOnce({
      total: 0,
      repoFacets: [],
      pathFacets: [],
      langFacets: [],
      hits: [],
    });
    fireEvent.change(input, { target: { value: 'noMatchHere' } });
    await screen.findByRole('button', { name: '清空分面筛选' });

    // Remove only the repo chip
    mockedSearch.mockResolvedValueOnce(mockResult);
    fireEvent.click(
      screen.getByRole('button', { name: '仓库: facebook/react, 移除仓库筛选：facebook/react' }),
    );

    await waitFor(() =>
      expect(mockedSearch).toHaveBeenLastCalledWith(
        expect.objectContaining({
          q: 'noMatchHere',
          repos: [],
          langs: ['TypeScript'],
        }),
        expect.anything(),
      ),
    );
    expect(
      screen.queryByRole('button', { name: '仓库: facebook/react, 移除仓库筛选：facebook/react' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '语言: TypeScript, 移除语言筛选：TypeScript' }),
    ).toBeInTheDocument();
  });

  it('preserves the active facet bar when clearing the search input via clear button or Escape', async () => {
    render(<CodeSearchView />);
    const input = screen.getByLabelText('代码搜索关键词') as HTMLInputElement;

    fireEvent.change(input, { target: { value: 'hello' } });
    await screen.findByRole('link', { name: 'facebook/react' });

    fireEvent.click(screen.getByTitle('TypeScript (2)'));
    await waitFor(() => expect(mockedSearch).toHaveBeenCalledTimes(2));

    // Clear query using the clear button
    fireEvent.click(screen.getByRole('button', { name: '清空' }));
    expect(input.value).toBe('');

    // Active filter bar stays visible in idle state
    expect(screen.getByTestId('code-search-active-filters')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '语言: TypeScript, 移除语言筛选：TypeScript' }),
    ).toBeInTheDocument();

    // Typing again and pressing Escape also preserves active filters
    fireEvent.change(input, { target: { value: 'world' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input.value).toBe('');
    expect(screen.getByTestId('code-search-active-filters')).toBeInTheDocument();

    // Clicking Clear filters resets facets cleanly without triggering a search
    const callsBeforeClear = mockedSearch.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: '清空筛选' }));
    expect(screen.queryByTestId('code-search-active-filters')).not.toBeInTheDocument();
    expect(mockedSearch).toHaveBeenCalledTimes(callsBeforeClear);
  });

  it('renders both Clear facet filters and Turn off Starred only independently when both are active on zero hits', async () => {
    render(<CodeSearchView />);
    const input = screen.getByLabelText('代码搜索关键词');

    fireEvent.change(input, { target: { value: 'hello' } });
    await screen.findByRole('link', { name: 'facebook/react' });

    // Enable starred-only and select a facet, then return only non-starred hits
    fireEvent.click(screen.getByLabelText('只显示我收藏的仓库'));
    mockedSearch.mockResolvedValueOnce({
      total: 1,
      repoFacets: [{ val: 'other/repo', count: 1 }],
      pathFacets: [],
      langFacets: [{ val: 'TypeScript', count: 1 }],
      hits: [
        {
          repo: 'other/repo',
          branch: 'main',
          path: 'src/other.ts',
          language: 'TypeScript',
          totalMatches: '1',
          snippetHtml: '<pre>other</pre>',
        },
      ],
    });
    fireEvent.click(screen.getByTitle('TypeScript (2)'));

    await screen.findByText(/收藏的仓库与当前 1 项分面筛选下没有匹配结果/);
    expect(screen.getByRole('button', { name: '清空分面筛选' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '关闭收藏过滤' })).toBeInTheDocument();

    // Turning off Starred only reveals the non-starred hit while keeping the TypeScript facet active
    fireEvent.click(screen.getByRole('button', { name: '关闭收藏过滤' }));
    expect(await screen.findByRole('link', { name: 'other/repo' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '语言: TypeScript, 移除语言筛选：TypeScript' }),
    ).toBeInTheDocument();
  });

  it('preserves loaded hits on load-more failure and retries only the next page in place', async () => {
    const page1Result: GrepSearchResult = {
      ...mockResult,
      total: 4,
    };
    const page2Result: GrepSearchResult = {
      ...mockResult,
      total: 4,
      hits: [
        {
          repo: 'vercel/next.js',
          branch: 'canary',
          path: 'packages/next/index.ts',
          language: 'TypeScript',
          totalMatches: '2',
          snippetHtml: '<pre><mark>hello</mark> next</pre>',
        },
      ],
    };

    mockedSearch
      .mockResolvedValueOnce(page1Result)
      .mockRejectedValueOnce(new Error('Next page failed'))
      .mockResolvedValueOnce(page2Result);

    render(<CodeSearchView />);
    fireEvent.change(screen.getByLabelText('代码搜索关键词'), { target: { value: 'hello' } });
    await screen.findByRole('link', { name: 'facebook/react' });

    fireEvent.click(screen.getByRole('button', { name: /加载更多/ }));

    // Compact retry error renders in place while page 1 hits remain intact
    const retryButton = await screen.findByRole('button', { name: '重试' });
    expect(screen.getByRole('link', { name: 'facebook/react' })).toBeInTheDocument();

    fireEvent.click(retryButton);
    expect(await screen.findByRole('link', { name: 'vercel/next.js' })).toBeInTheDocument();
    expect(mockedSearch).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 2 }),
      expect.anything(),
    );
  });

  it('hides stale hits and load-more button when a new keyword search fails, and retries from page 1', async () => {
    const page1WithMore: GrepSearchResult = {
      ...mockResult,
      total: 10,
    };
    const recoveredResult: GrepSearchResult = {
      total: 1,
      repoFacets: [{ val: 'vercel/next.js', count: 1 }],
      pathFacets: [],
      langFacets: [{ val: 'TypeScript', count: 1 }],
      hits: [
        {
          repo: 'vercel/next.js',
          branch: 'main',
          path: 'packages/next/router.ts',
          language: 'TypeScript',
          totalMatches: '1',
          snippetHtml: '<pre><mark>router</mark></pre>',
        },
      ],
    };

    mockedSearch
      .mockResolvedValueOnce(page1WithMore)
      .mockRejectedValueOnce(new Error('Network down'))
      .mockResolvedValueOnce(recoveredResult);

    render(<CodeSearchView />);
    const input = screen.getByLabelText('代码搜索关键词');
    fireEvent.change(input, { target: { value: 'hello' } });
    await screen.findByRole('link', { name: 'facebook/react' });
    expect(screen.getByRole('button', { name: /加载更多/ })).toBeInTheDocument();

    // Changing keyword to a failing search must clear old hits, facets, and load-more button
    fireEvent.change(input, { target: { value: 'router' } });
    await screen.findByTestId('code-search-error-state');

    expect(screen.queryByRole('link', { name: 'facebook/react' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /加载更多/ })).not.toBeInTheDocument();
    expect(screen.queryByTitle('TypeScript (2)')).not.toBeInTheDocument();

    // Clicking retry runs page 1 for the new keyword and restores results cleanly
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByRole('link', { name: 'vercel/next.js' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'facebook/react' })).not.toBeInTheDocument();
    expect(mockedSearch).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: 'router', page: 1 }),
      expect.anything(),
    );
  });

  it('advances page across consecutive load-more clicks (page 1 -> page 2 -> page 3) and accumulates hits', async () => {
    const page1Result: GrepSearchResult = {
      ...mockResult,
      total: 6,
    };
    const page2Result: GrepSearchResult = {
      ...mockResult,
      total: 6,
      hits: [
        {
          repo: 'vercel/next.js',
          branch: 'canary',
          path: 'packages/next/index.ts',
          language: 'TypeScript',
          totalMatches: '2',
          snippetHtml: '<pre><mark>hello</mark> next</pre>',
        },
        {
          repo: 'vitejs/vite',
          branch: 'main',
          path: 'packages/vite/src/index.ts',
          language: 'TypeScript',
          totalMatches: '1',
          snippetHtml: '<pre><mark>hello</mark> vite</pre>',
        },
      ],
    };
    const page3Result: GrepSearchResult = {
      ...mockResult,
      total: 6,
      hits: [
        {
          repo: 'tailwindlabs/tailwindcss',
          branch: 'main',
          path: 'packages/tailwindcss/src/index.ts',
          language: 'TypeScript',
          totalMatches: '1',
          snippetHtml: '<pre><mark>hello</mark> tailwind</pre>',
        },
        {
          repo: 'pmndrs/zustand',
          branch: 'main',
          path: 'src/react.ts',
          language: 'TypeScript',
          totalMatches: '1',
          snippetHtml: '<pre><mark>hello</mark> zustand</pre>',
        },
      ],
    };

    mockedSearch
      .mockResolvedValueOnce(page1Result)
      .mockResolvedValueOnce(page2Result)
      .mockResolvedValueOnce(page3Result);

    render(<CodeSearchView />);
    fireEvent.change(screen.getByLabelText('代码搜索关键词'), { target: { value: 'hello' } });

    // Page 1 loaded
    expect(await screen.findByRole('link', { name: 'facebook/react' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'other/repo' })).toBeInTheDocument();
    expect(mockedSearch).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ q: 'hello', page: 1 }),
      expect.anything(),
    );

    // Click Load More -> Page 2 loaded
    fireEvent.click(screen.getByRole('button', { name: /加载更多/ }));
    expect(await screen.findByRole('link', { name: 'vercel/next.js' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'vitejs/vite' })).toBeInTheDocument();
    expect(mockedSearch).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ q: 'hello', page: 2 }),
      expect.anything(),
    );

    // Click Load More again -> Page 3 requested and accumulated with pages 1 & 2
    fireEvent.click(screen.getByRole('button', { name: /加载更多/ }));
    expect(
      await screen.findByRole('link', { name: 'tailwindlabs/tailwindcss' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'pmndrs/zustand' })).toBeInTheDocument();
    expect(mockedSearch).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ q: 'hello', page: 3 }),
      expect.anything(),
    );

    // All 6 hits across 3 pages are present and Load More is hidden once all hits are loaded
    expect(screen.getByRole('link', { name: 'facebook/react' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'other/repo' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'vercel/next.js' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'vitejs/vite' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /加载更多/ })).not.toBeInTheDocument();
  });

  it('deterministically increments page (1 -> 2 -> 3) under React 18 async batching with deferred network resolution', async () => {
    const createDeferred = <T,>() => {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((res) => {
        resolve = res;
      });
      return { promise, resolve };
    };

    const page1Deferred = createDeferred<GrepSearchResult>();
    const page2Deferred = createDeferred<GrepSearchResult>();
    const page3Deferred = createDeferred<GrepSearchResult>();

    const page1Result: GrepSearchResult = {
      ...mockResult,
      total: 6,
    };
    const page2Result: GrepSearchResult = {
      ...mockResult,
      total: 6,
      hits: [
        {
          repo: 'vercel/next.js',
          branch: 'canary',
          path: 'packages/next/index.ts',
          language: 'TypeScript',
          totalMatches: '2',
          snippetHtml: '<pre><mark>hello</mark> next</pre>',
        },
        {
          repo: 'vitejs/vite',
          branch: 'main',
          path: 'packages/vite/src/index.ts',
          language: 'TypeScript',
          totalMatches: '1',
          snippetHtml: '<pre><mark>hello</mark> vite</pre>',
        },
      ],
    };
    const page3Result: GrepSearchResult = {
      ...mockResult,
      total: 6,
      hits: [
        {
          repo: 'tailwindlabs/tailwindcss',
          branch: 'main',
          path: 'packages/tailwindcss/src/index.ts',
          language: 'TypeScript',
          totalMatches: '1',
          snippetHtml: '<pre><mark>hello</mark> tailwind</pre>',
        },
        {
          repo: 'pmndrs/zustand',
          branch: 'main',
          path: 'src/react.ts',
          language: 'TypeScript',
          totalMatches: '1',
          snippetHtml: '<pre><mark>hello</mark> zustand</pre>',
        },
      ],
    };

    mockedSearch
      .mockReturnValueOnce(page1Deferred.promise)
      .mockReturnValueOnce(page2Deferred.promise)
      .mockReturnValueOnce(page3Deferred.promise);

    render(<CodeSearchView />);
    const input = screen.getByLabelText('代码搜索关键词');
    fireEvent.change(input, { target: { value: 'hello' } });
    // Trigger page 1 immediately via Enter so timer batching is deterministic
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(mockedSearch).toHaveBeenCalledTimes(1));
    // Resolve outside React event handlers in a macrotask to exercise React 18 automatic batching
    setTimeout(() => page1Deferred.resolve(page1Result), 0);

    expect(await screen.findByRole('link', { name: 'facebook/react' })).toBeInTheDocument();
    const loadMorePage2 = await screen.findByRole('button', { name: /加载更多.*2.*6/ });
    fireEvent.click(loadMorePage2);

    await waitFor(() => expect(mockedSearch).toHaveBeenCalledTimes(2));
    setTimeout(() => page2Deferred.resolve(page2Result), 0);

    expect(await screen.findByRole('link', { name: 'vercel/next.js' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'vitejs/vite' })).toBeInTheDocument();
    const loadMorePage3 = await screen.findByRole('button', { name: /加载更多.*4.*6/ });
    fireEvent.click(loadMorePage3);

    await waitFor(() => expect(mockedSearch).toHaveBeenCalledTimes(3));
    setTimeout(() => page3Deferred.resolve(page3Result), 0);

    expect(
      await screen.findByRole('link', { name: 'tailwindlabs/tailwindcss' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'pmndrs/zustand' })).toBeInTheDocument();

    // Strict page progression 1 -> 2 -> 3 with zero duplicate page 2 requests
    expect(mockedSearch.mock.calls.map(([params]) => params.page)).toEqual([1, 2, 3]);
    expect(screen.getByRole('link', { name: 'facebook/react' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'other/repo' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'vercel/next.js' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'vitejs/vite' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /加载更多/ })).not.toBeInTheDocument();
  });

  it('advances from page 2 to page 3 after a failed page-2 load-more is retried and succeeds', async () => {
    const page1Result: GrepSearchResult = { ...mockResult, total: 6 };
    const page2Result: GrepSearchResult = {
      ...mockResult,
      total: 6,
      hits: [
        {
          repo: 'vercel/next.js',
          branch: 'canary',
          path: 'packages/next/index.ts',
          language: 'TypeScript',
          totalMatches: '2',
          snippetHtml: '<pre><mark>hello</mark> next</pre>',
        },
        {
          repo: 'vitejs/vite',
          branch: 'main',
          path: 'packages/vite/src/index.ts',
          language: 'TypeScript',
          totalMatches: '1',
          snippetHtml: '<pre><mark>hello</mark> vite</pre>',
        },
      ],
    };
    const page3Result: GrepSearchResult = {
      ...mockResult,
      total: 6,
      hits: [
        {
          repo: 'tailwindlabs/tailwindcss',
          branch: 'main',
          path: 'packages/tailwindcss/src/index.ts',
          language: 'TypeScript',
          totalMatches: '1',
          snippetHtml: '<pre><mark>hello</mark> tailwind</pre>',
        },
        {
          repo: 'pmndrs/zustand',
          branch: 'main',
          path: 'src/react.ts',
          language: 'TypeScript',
          totalMatches: '1',
          snippetHtml: '<pre><mark>hello</mark> zustand</pre>',
        },
      ],
    };

    mockedSearch
      .mockResolvedValueOnce(page1Result)
      .mockRejectedValueOnce(new Error('Transient page 2 error'))
      .mockResolvedValueOnce(page2Result)
      .mockResolvedValueOnce(page3Result);

    render(<CodeSearchView />);
    const input = screen.getByLabelText('代码搜索关键词');
    fireEvent.change(input, { target: { value: 'hello' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(await screen.findByRole('link', { name: 'facebook/react' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /加载更多/ }));

    // Page 2 fails -> retry in place
    const retryButton = await screen.findByRole('button', { name: '重试' });
    fireEvent.click(retryButton);

    expect(await screen.findByRole('link', { name: 'vercel/next.js' })).toBeInTheDocument();
    // Clicking Load More again must request page 3, not page 2
    fireEvent.click(screen.getByRole('button', { name: /加载更多/ }));

    expect(
      await screen.findByRole('link', { name: 'tailwindlabs/tailwindcss' }),
    ).toBeInTheDocument();
    expect(mockedSearch.mock.calls.map(([params]) => params.page)).toEqual([1, 2, 2, 3]);
    expect(screen.queryByRole('button', { name: /加载更多/ })).not.toBeInTheDocument();
  });
});

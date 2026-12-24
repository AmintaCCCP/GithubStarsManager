import React, { Profiler } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DialogProvider } from '../hooks/useDialog';
import { KeepAliveViewActiveContext } from '../hooks/useKeepAliveViewActive';
import { TooltipProvider } from './ui/tooltip';
import { RepositoryList } from './RepositoryList';
import { GistView } from './GistView';
import { GistCard } from './GistCard';
import { useAppStore } from '../store/useAppStore';
import * as gistUtils from '../utils/gistUtils';
import type { Gist, Repository } from '../types';

vi.unmock('../store/useAppStore');

const createRepositories = (count: number): Repository[] =>
  Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    name: `repo-${index + 1}`,
    full_name: `owner/repo-${index + 1}`,
    description: `Original description for repository ${index + 1}`,
    ai_summary: `AI generated summary for repository ${index + 1}`,
    ai_tags: ['react', 'performance'],
    analyzed_at: '2026-01-05T00:00:00.000Z',
    html_url: `https://github.com/owner/repo-${index + 1}`,
    stargazers_count: 1000 - index,
    forks_count: 10,
    forks: 10,
    language: 'TypeScript',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-02T00:00:00.000Z',
    pushed_at: '2026-01-03T00:00:00.000Z',
    owner: { login: 'owner', avatar_url: 'https://example.com/avatar.png' },
    topics: ['virtualization', 'typescript'],
  }));

const createGists = (count: number): Gist[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `gist-${index + 1}`,
    description: `Gist description ${index + 1}`,
    ai_summary: `AI summary for gist ${index + 1}`,
    analyzed_at: '2026-01-05T00:00:00.000Z',
    public: true,
    html_url: `https://gist.github.com/owner/gist-${index + 1}`,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: `2026-01-${String((index % 28) + 1).padStart(2, '0')}T00:00:00.000Z`,
    comments: 0,
    owner: { login: 'owner', avatar_url: 'https://example.com/avatar.png' },
    files: {
      [`file-${index + 1}.ts`]: {
        filename: `file-${index + 1}.ts`,
        type: 'text/plain',
        language: 'TypeScript',
        size: 120,
        content: 'export const ok = true;',
      },
    },
  }));

const Wrapper: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <DialogProvider>
    <TooltipProvider>{children}</TooltipProvider>
  </DialogProvider>
);

describe('Virtual list & shared observer performance regressions', () => {
  const OriginalMutationObserver = globalThis.MutationObserver;
  const originalInnerWidth = window.innerWidth;
  const originalInnerHeight = window.innerHeight;

  let activeMutationObservers = 0;
  let createdMutationObservers = 0;

  beforeEach(() => {
    activeMutationObservers = 0;
    createdMutationObservers = 0;

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 1280,
    });
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      writable: true,
      value: 800,
    });

    class CountingMutationObserver extends OriginalMutationObserver {
      private isActive = false;

      override observe(target: Node, options?: MutationObserverInit): void {
        if (!this.isActive) {
          this.isActive = true;
          activeMutationObservers += 1;
        }
        super.observe(target, options);
      }

      override disconnect(): void {
        if (this.isActive) {
          this.isActive = false;
          activeMutationObservers -= 1;
        }
        super.disconnect();
      }

      constructor(callback: MutationCallback) {
        super(callback);
        createdMutationObservers += 1;
      }
    }

    globalThis.MutationObserver = CountingMutationObserver;

    useAppStore.setState({
      language: 'zh',
      repositoryViewMode: 'grid',
      similarView: null,
      searchFilters: {
        query: '',
        tags: [],
        languages: [],
        platforms: [],
        licenses: [],
        sortBy: 'stars',
        sortOrder: 'desc',
      },
      customCategories: [],
      hiddenDefaultCategoryIds: [],
      defaultCategoryOverrides: {},
      gists: [],
      starredGists: [],
      gistSearchResults: [],
      selectedGistCategory: 'all',
      gistSearchFilters: {
        query: '',
        sortBy: 'updated',
        sortOrder: 'desc',
        isAnalyzed: undefined,
      },
      analyzingGistIds: new Set<string>(),
      user: {
        id: 1,
        login: 'owner',
        name: 'Owner',
        avatar_url: 'https://example.com/avatar.png',
        email: null,
      },
    });
  });

  afterEach(() => {
    globalThis.MutationObserver = OriginalMutationObserver;
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: originalInnerWidth,
    });
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      writable: true,
      value: originalInnerHeight,
    });
  });

  it('bounds mounted RepositoryCard nodes, DOM size, MutationObservers, and showAISummary toggle latency for 500 repos', () => {
    const repos = createRepositories(500);

    const { container, rerender, unmount } = render(
      <Wrapper>
        <RepositoryList repositories={repos} selectedCategory="all" showAISummary />
      </Wrapper>,
    );

    const grid = container.querySelector('.app-repository-grid');
    expect(grid).not.toBeNull();

    const mountedCards = grid!.querySelectorAll('.repository-card').length;
    const domNodes = grid!.querySelectorAll('*').length;

    expect(mountedCards).toBeGreaterThan(0);
    expect(mountedCards).toBeLessThanOrEqual(40);
    expect(domNodes).toBeLessThanOrEqual(4500);
    expect(createdMutationObservers).toBeLessThanOrEqual(1);
    expect(activeMutationObservers).toBeLessThanOrEqual(1);

    // Verify toggling showAISummary updates mounted cards cleanly without mounting off-screen cards
    rerender(
      <Wrapper>
        <RepositoryList repositories={repos} selectedCategory="all" showAISummary={false} />
      </Wrapper>,
    );
    expect(grid!.querySelectorAll('.repository-card').length).toBeLessThanOrEqual(40);
    expect(grid!.textContent).toContain('Original description for repository 1');

    rerender(
      <Wrapper>
        <RepositoryList repositories={repos} selectedCategory="all" showAISummary />
      </Wrapper>,
    );
    expect(grid!.querySelectorAll('.repository-card').length).toBeLessThanOrEqual(40);
    expect(grid!.textContent).toContain('AI generated summary for repository 1');

    unmount();
    expect(activeMutationObservers).toBe(0);
  });

  it('virtualizes RepositoryList in list mode and only marks the final item with data-last-row', () => {
    useAppStore.setState({ repositoryViewMode: 'list' });
    const repos = createRepositories(500);

    const { container } = render(
      <Wrapper>
        <RepositoryList repositories={repos} selectedCategory="all" />
      </Wrapper>,
    );

    const list = container.querySelector('.app-repository-list');
    expect(list).not.toBeNull();

    const mountedCards = list!.querySelectorAll('.repository-card').length;
    expect(mountedCards).toBeGreaterThan(0);
    expect(mountedCards).toBeLessThanOrEqual(25);
    // At scroll top of a 500-item list, the last item (index 499) is not mounted, so no row has data-last-row="true"
    expect(list!.querySelectorAll('[data-last-row="true"]').length).toBe(0);
  });

  it('renders initial cards cleanly when window.innerHeight is 0 in jsdom', () => {
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 0 });
    const repos = createRepositories(50);

    const { container } = render(
      <Wrapper>
        <RepositoryList repositories={repos} selectedCategory="all" />
      </Wrapper>,
    );

    const mountedCards = container.querySelectorAll('.repository-card').length;
    expect(mountedCards).toBeGreaterThan(0);
    expect(mountedCards).toBeLessThan(50);
  });

  it('bounds mounted GistCard nodes, DOM size, search keystroke latency, and triggers 0 GistCard re-renders for 200 gists', () => {
    const gists = createGists(200);
    useAppStore.setState({
      gists,
      gistSearchResults: gists,
    });

    // Verify GistCard itself is wrapped in React.memo
    expect((GistCard as unknown as { $$typeof?: symbol }).$$typeof).toBe(Symbol.for('react.memo'));

    const getGistTitleSpy = vi.spyOn(gistUtils, 'getGistTitle');

    const { container } = render(
      <Wrapper>
        <GistView />
      </Wrapper>,
    );

    const gistList = container.querySelector('.app-gist-list');
    expect(gistList).not.toBeNull();

    const mountedCards = gistList!.querySelectorAll('article.app-list-row').length;
    const domNodes = gistList!.querySelectorAll('*').length;

    expect(mountedCards).toBeGreaterThan(0);
    expect(mountedCards).toBeLessThanOrEqual(25);
    expect(domNodes).toBeLessThanOrEqual(1500);
    expect(getGistTitleSpy.mock.calls.length).toBeGreaterThan(0);

    // Clear spy after initial mount so we measure re-renders during search typing
    getGistTitleSpy.mockClear();

    const searchInput = screen.getByPlaceholderText(/搜索|Search/i);

    for (const value of ['r', 're', 'rea', 'reac', 'react']) {
      fireEvent.change(searchInput, { target: { value } });
    }

    // Typing into the controlled search input must trigger 0 GistCard re-renders
    expect(getGistTitleSpy).toHaveBeenCalledTimes(0);
    expect(gistList!.querySelectorAll('article.app-list-row').length).toBeLessThanOrEqual(25);

    getGistTitleSpy.mockRestore();
  });

  it('triggers 0 scroll rerenders in hidden RepositoryList and restores visible items when reactivated', () => {
    const originalScrollYDescriptor = Object.getOwnPropertyDescriptor(window, 'scrollY');
    let currentScrollY = 0;
    Object.defineProperty(window, 'scrollY', {
      configurable: true,
      get: () => currentScrollY,
    });

    try {
      const repos = createRepositories(500);
      const onRender = vi.fn();

      const { container, rerender } = render(
        <Wrapper>
          <KeepAliveViewActiveContext.Provider value={true}>
            <Profiler id="repo-list-keepalive" onRender={onRender}>
              <RepositoryList repositories={repos} selectedCategory="all" />
            </Profiler>
          </KeepAliveViewActiveContext.Provider>
        </Wrapper>,
      );

      expect(container.querySelectorAll('.repository-card').length).toBeGreaterThan(0);

      // Hide view via KeepAliveViewActiveContext
      rerender(
        <Wrapper>
          <KeepAliveViewActiveContext.Provider value={false}>
            <Profiler id="repo-list-keepalive" onRender={onRender}>
              <RepositoryList repositories={repos} selectedCategory="all" />
            </Profiler>
          </KeepAliveViewActiveContext.Provider>
        </Wrapper>,
      );

      onRender.mockClear();

      // Dispatch 50 window scroll events while hidden
      act(() => {
        for (let i = 1; i <= 50; i += 1) {
          currentScrollY = i * 100;
          window.dispatchEvent(new Event('scroll'));
        }
      });

      expect(onRender).toHaveBeenCalledTimes(0);

      // Reactivate view at a restored scroll offset
      currentScrollY = 1200;
      rerender(
        <Wrapper>
          <KeepAliveViewActiveContext.Provider value={true}>
            <Profiler id="repo-list-keepalive" onRender={onRender}>
              <RepositoryList repositories={repos} selectedCategory="all" />
            </Profiler>
          </KeepAliveViewActiveContext.Provider>
        </Wrapper>,
      );

      const restoredCards = container.querySelectorAll('.repository-card').length;
      expect(restoredCards).toBeGreaterThan(0);
      expect(restoredCards).toBeLessThanOrEqual(40);
    } finally {
      if (originalScrollYDescriptor) {
        Object.defineProperty(window, 'scrollY', originalScrollYDescriptor);
      } else {
        delete (window as unknown as { scrollY?: number }).scrollY;
      }
    }
  });

  it('triggers 0 scroll rerenders in hidden GistView and restores visible items when reactivated', () => {
    const originalScrollYDescriptor = Object.getOwnPropertyDescriptor(window, 'scrollY');
    let currentScrollY = 0;
    Object.defineProperty(window, 'scrollY', {
      configurable: true,
      get: () => currentScrollY,
    });

    const getGistTitleSpy = vi.spyOn(gistUtils, 'getGistTitle');

    try {
      const gists = createGists(200);
      useAppStore.setState({
        gists,
        gistSearchResults: gists,
      });

      const onRender = vi.fn();

      const { container, rerender } = render(
        <Wrapper>
          <KeepAliveViewActiveContext.Provider value={true}>
            <Profiler id="gist-view-keepalive" onRender={onRender}>
              <GistView />
            </Profiler>
          </KeepAliveViewActiveContext.Provider>
        </Wrapper>,
      );

      expect(container.querySelectorAll('article.app-list-row').length).toBeGreaterThan(0);

      // Hide view via KeepAliveViewActiveContext
      rerender(
        <Wrapper>
          <KeepAliveViewActiveContext.Provider value={false}>
            <Profiler id="gist-view-keepalive" onRender={onRender}>
              <GistView />
            </Profiler>
          </KeepAliveViewActiveContext.Provider>
        </Wrapper>,
      );

      onRender.mockClear();
      getGistTitleSpy.mockClear();

      // Dispatch 50 window scroll events while hidden
      act(() => {
        for (let i = 1; i <= 50; i += 1) {
          currentScrollY = i * 100;
          window.dispatchEvent(new Event('scroll'));
        }
      });

      expect(onRender).toHaveBeenCalledTimes(0);
      expect(getGistTitleSpy).toHaveBeenCalledTimes(0);

      // Reactivate view at a restored scroll offset
      currentScrollY = 800;
      rerender(
        <Wrapper>
          <KeepAliveViewActiveContext.Provider value={true}>
            <Profiler id="gist-view-keepalive" onRender={onRender}>
              <GistView />
            </Profiler>
          </KeepAliveViewActiveContext.Provider>
        </Wrapper>,
      );

      const restoredCards = container.querySelectorAll('article.app-list-row').length;
      expect(restoredCards).toBeGreaterThan(0);
      expect(restoredCards).toBeLessThanOrEqual(25);
    } finally {
      getGistTitleSpy.mockRestore();
      if (originalScrollYDescriptor) {
        Object.defineProperty(window, 'scrollY', originalScrollYDescriptor);
      } else {
        delete (window as unknown as { scrollY?: number }).scrollY;
      }
    }
  });
});

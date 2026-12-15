import React from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('../store/useAppStore');

import { TooltipProvider } from './ui/tooltip';
import { RepositoryCard } from './RepositoryCard';
import { DialogProvider } from '../hooks/useDialog';
import * as cardActionsModule from '../features/repositories/hooks/useRepositoryCardActions';
import { useAppStore } from '../store/useAppStore';
import type { Category, Release, Repository } from '../types';

vi.mock('./FloatingTooltip', () => ({
  FloatingTooltip: () => null,
}));

vi.mock('./RepositoryEditModal', () => ({
  RepositoryEditModal: () => null,
}));

vi.mock('./ReadmeModal', () => ({
  ReadmeModal: () => null,
}));

vi.mock('./RepositoryReleaseSheet', () => ({
  RepositoryReleaseSheet: () => null,
}));

vi.mock('../plugins/pluginClient', () => ({
  pluginClient: {
    isSupported: () => false,
    list: vi.fn().mockResolvedValue([]),
    runAction: vi.fn(),
  },
}));

const CARD_COUNT = 50;
const EMPTY_CATEGORIES: Category[] = [];

const makeRepository = (id: number): Repository => ({
  id,
  name: `repo-${id}`,
  full_name: `owner/repo-${id}`,
  description: `Description for repo ${id}`,
  html_url: `https://github.com/owner/repo-${id}`,
  stargazers_count: 100 + id,
  forks_count: 5,
  forks: 5,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  pushed_at: '2026-01-03T00:00:00.000Z',
  owner: {
    login: 'owner',
    avatar_url: 'https://example.com/avatar.png',
  },
  topics: ['cli'],
  ai_platforms: ['cli'],
});

const makeRelease = (id: number, repoId: number, assetName: string, updatedAssetIds: number[] = []): Release => ({
  id,
  tag_name: `v1.0.${id}`,
  name: `Release ${id}`,
  body: 'Release notes',
  published_at: '2026-01-10T00:00:00.000Z',
  html_url: `https://github.com/owner/repo-${repoId}/releases/tag/v1.0.${id}`,
  assets: [
    {
      id: id * 100 + 1,
      name: assetName,
      size: 1024,
      download_count: 10,
      browser_download_url: `https://example.com/${assetName}`,
      content_type: 'application/octet-stream',
      created_at: '2026-01-10T00:00:00.000Z',
      updated_at: '2026-01-10T00:00:00.000Z',
    },
  ],
  repository: {
    id: repoId,
    full_name: `owner/repo-${repoId}`,
    name: `repo-${repoId}`,
  },
  is_read: false,
  updated_asset_ids: updatedAssetIds,
});

const CardGrid: React.FC = () => {
  const repositories = useAppStore((state) => state.repositories);
  return (
    <DialogProvider>
      <TooltipProvider>
        <div>
          {repositories.map((repo) => (
            <RepositoryCard
              key={repo.id}
              repository={repo}
              allCategories={EMPTY_CATEGORIES}
              viewMode="grid"
            />
          ))}
        </div>
      </TooltipProvider>
    </DialogProvider>
  );
};

describe('RepositoryCard store subscription scoping', () => {
  const initialState = useAppStore.getState();

  beforeEach(() => {
    const repos = Array.from({ length: CARD_COUNT }, (_, i) => makeRepository(i + 1));
    const releases = [
      makeRelease(1001, 1, 'app-macos.dmg', [100101]),
      makeRelease(1002, 2, 'app-linux.AppImage', [100201]),
    ];
    useAppStore.setState({
      ...initialState,
      repositories: repos,
      releases,
      readReleases: new Set<number>(),
      releaseSubscriptions: new Set<number>([1]),
      analyzingRepositoryIds: new Set<number>(),
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    useAppStore.setState(initialState, true);
  });

  it('re-renders only the targeted RepositoryCard out of 50 mounted cards on updateRepository', () => {
    const renderCounts = new Map<number, number>();
    const originalHook = cardActionsModule.useRepositoryCardActions;
    vi.spyOn(cardActionsModule, 'useRepositoryCardActions').mockImplementation((options) => {
      renderCounts.set(options.repository.id, (renderCounts.get(options.repository.id) ?? 0) + 1);
      return originalHook(options);
    });

    render(<CardGrid />);
    expect(renderCounts.size).toBe(CARD_COUNT);

    renderCounts.clear();

    const targetRepo = useAppStore.getState().repositories[0];
    const start = performance.now();
    act(() => {
      useAppStore.getState().updateRepository({
        ...targetRepo,
        ai_summary: 'Updated AI summary for card 1',
        analyzed_at: '2026-02-01T00:00:00.000Z',
      });
    });
    const elapsedMs = performance.now() - start;

    const totalRerenders = [...renderCounts.values()].reduce((sum, count) => sum + count, 0);
    console.info(
      `[bench] updateRepository (50 mounted cards): ${elapsedMs.toFixed(2)}ms, re-rendered cards=${renderCounts.size}, total renders=${totalRerenders}`,
    );

    expect(renderCounts.size).toBe(1);
    expect(renderCounts.has(targetRepo.id)).toBe(true);
  });

  it('triggers zero RepositoryCard re-renders on markReleaseAsRead and unrelated addReleases', () => {
    const renderCounts = new Map<number, number>();
    const originalHook = cardActionsModule.useRepositoryCardActions;
    vi.spyOn(cardActionsModule, 'useRepositoryCardActions').mockImplementation((options) => {
      renderCounts.set(options.repository.id, (renderCounts.get(options.repository.id) ?? 0) + 1);
      return originalHook(options);
    });

    render(<CardGrid />);
    expect(renderCounts.size).toBe(CARD_COUNT);

    renderCounts.clear();

    // Release 1001 has updated_asset_ids: [100101], so markReleaseAsRead replaces state.releases
    const markStart = performance.now();
    act(() => {
      useAppStore.getState().markReleaseAsRead(1001);
    });
    const markElapsedMs = performance.now() - markStart;
    const markRerenders = [...renderCounts.values()].reduce((sum, count) => sum + count, 0);

    console.info(
      `[bench] markReleaseAsRead (50 mounted cards): ${markElapsedMs.toFixed(2)}ms, re-rendered cards=${renderCounts.size}, total renders=${markRerenders}`,
    );
    expect(markRerenders).toBe(0);

    renderCounts.clear();

    // Add a release for an unmounted repository (id 9999)
    const addStart = performance.now();
    act(() => {
      useAppStore.getState().addReleases([
        makeRelease(2001, 9999, 'other-setup.exe'),
      ]);
    });
    const addElapsedMs = performance.now() - addStart;
    const addRerenders = [...renderCounts.values()].reduce((sum, count) => sum + count, 0);

    console.info(
      `[bench] addReleases unrelated repo (50 mounted cards): ${addElapsedMs.toFixed(2)}ms, re-rendered cards=${renderCounts.size}, total renders=${addRerenders}`,
    );
    expect(addRerenders).toBe(0);

    // Adding a release that changes repo 3's detected platforms should re-render ONLY repo 3
    renderCounts.clear();
    act(() => {
      useAppStore.getState().addReleases([
        makeRelease(2002, 3, 'repo3-setup.exe'),
      ]);
    });
    expect(renderCounts.size).toBe(1);
    expect(renderCounts.has(3)).toBe(true);
  });
});

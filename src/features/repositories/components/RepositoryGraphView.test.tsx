import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Category, Repository } from '../../../types';
import * as starGraph from '../application/starGraph';
import type { StarGraphNode } from '../application/starGraph';
import { RepositoryGraphView } from './RepositoryGraphView';

interface RecordedFrame {
  translate: [number, number] | null;
  viewportScale: number | null;
  circles: Array<{ x: number; y: number; r: number }>;
}

const categories: Category[] = [
  { id: 'all', name: 'All', icon: 'folder', keywords: [] },
  { id: 'cat-dev', name: 'DevTools', icon: 'wrench', keywords: ['cli'] },
  { id: 'cat-ai', name: 'AI', icon: 'bot', keywords: ['llm'] },
];

function makeRepo(id: number, overrides: Partial<Repository> = {}): Repository {
  return {
    id,
    name: `repo-${id}`,
    full_name: `acme/repo-${id}`,
    description: `Repository ${id} description`,
    html_url: `https://github.com/acme/repo-${id}`,
    stargazers_count: 100 * id,
    forks: 10,
    forks_count: 10,
    language: 'TypeScript',
    topics: ['cli', 'dev'],
    custom_category: id % 2 === 0 ? 'AI' : 'DevTools',
    custom_tags: ['toolkit'],
    created_at: '2025-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    pushed_at: '2026-12-01T00:00:00Z',
    owner: { login: 'acme', avatar_url: '' },
    ...overrides,
  };
}

describe('RepositoryGraphView viewport and simulation stability', () => {
  let frames: RecordedFrame[];
  let currentFrame: RecordedFrame | null;
  let originalGetContext: typeof HTMLCanvasElement.prototype.getContext;
  let rafSpy: ReturnType<typeof vi.spyOn>;
  let cancelRafSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    frames = [];
    currentFrame = null;
    originalGetContext = HTMLCanvasElement.prototype.getContext;

    // Prevent infinite rAF simulation loops in jsdom while still verifying warmup + explicit triggers
    let nextRafId = 1;
    rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => {
      nextRafId += 1;
      return nextRafId;
    });
    cancelRafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);

    const mockCtx = {
      save: vi.fn(() => {
        currentFrame = { translate: null, viewportScale: null, circles: [] };
        frames.push(currentFrame);
      }),
      restore: vi.fn(),
      scale: vi.fn((sx: number) => {
        // First scale() is DPR (before translate); second scale() is viewport scale (after translate)
        if (currentFrame && currentFrame.translate !== null) {
          currentFrame.viewportScale = sx;
        }
      }),
      clearRect: vi.fn(),
      translate: vi.fn((tx: number, ty: number) => {
        if (currentFrame) {
          currentFrame.translate = [tx, ty];
        }
      }),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      arc: vi.fn((x: number, y: number, r: number) => {
        if (currentFrame) {
          currentFrame.circles.push({ x, y, r });
        }
      }),
      fill: vi.fn(),
      stroke: vi.fn(),
      fillText: vi.fn(),
      lineCap: 'round',
      lineWidth: 1,
      strokeStyle: '',
      fillStyle: '',
      globalAlpha: 1,
      font: '',
      textAlign: 'center',
      textBaseline: 'top',
    } as unknown as CanvasRenderingContext2D;

    HTMLCanvasElement.prototype.getContext = vi.fn(
      () => mockCtx,
    ) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  });

  afterEach(() => {
    cleanup();
    HTMLCanvasElement.prototype.getContext = originalGetContext;
    rafSpy.mockRestore();
    cancelRafSpy.mockRestore();
    vi.restoreAllMocks();
  });

  it('does not reset node coordinates, simulation, or viewport pan/zoom when clicking a node or typing a search query', () => {
    const stepSpy = vi.spyOn(starGraph, 'stepStarGraphLayout');
    const repos = [makeRepo(1), makeRepo(2), makeRepo(3)];

    render(<RepositoryGraphView repositories={repos} categories={categories} />);

    // Initial warmup ran once on mount
    const initialStepCalls = stepSpy.mock.calls.length;
    expect(initialStepCalls).toBeGreaterThan(0);

    const canvas = screen.getByTestId('repository-graph-view').querySelector('canvas');
    expect(canvas).not.toBeNull();
    if (!canvas) return;

    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      bottom: 600,
      right: 960,
      width: 960,
      height: 600,
      toJSON: () => ({}),
    });

    // User zooms in and pans the canvas
    const zoomInBtn = screen.getByRole('button', { name: /放大|Zoom in/i });
    fireEvent.click(zoomInBtn);
    fireEvent.pointerDown(canvas, { clientX: 200, clientY: 200 });
    fireEvent.pointerMove(canvas, { clientX: 260, clientY: 245 });
    fireEvent.pointerUp(canvas, { clientX: 260, clientY: 245 });

    const frameAfterPanZoom = frames[frames.length - 1];
    expect(frameAfterPanZoom).toBeDefined();
    expect(frameAfterPanZoom.translate).not.toBeNull();
    expect(frameAfterPanZoom.viewportScale).not.toBeNull();
    expect(frameAfterPanZoom.circles.length).toBeGreaterThan(0);

    const [txBefore, tyBefore] = frameAfterPanZoom.translate!;
    const scaleBefore = frameAfterPanZoom.viewportScale!;
    const targetCircle = frameAfterPanZoom.circles[0];
    const circlesSnapshotBefore = frameAfterPanZoom.circles.map((c) => ({ x: c.x, y: c.y }));

    // Convert the first drawn circle's world coordinates back to screen coordinates and click it
    const clickClientX = txBefore + targetCircle.x * scaleBefore;
    const clickClientY = tyBefore + targetCircle.y * scaleBefore;

    const frameCountBeforeClick = frames.length;
    fireEvent.pointerDown(canvas, { clientX: clickClientX, clientY: clickClientY });
    fireEvent.pointerUp(canvas, { clientX: clickClientX, clientY: clickClientY });

    // Clicking a node should re-render with selection highlight, NOT re-run layout or reset viewport
    expect(stepSpy.mock.calls.length).toBe(initialStepCalls);
    expect(frames.length).toBeGreaterThan(frameCountBeforeClick);

    const frameAfterClick = frames[frames.length - 1];
    expect(frameAfterClick.translate).toEqual([txBefore, tyBefore]);
    expect(frameAfterClick.viewportScale).toBeCloseTo(scaleBefore, 6);
    // Node positions remain unchanged (filter out any extra halo circle by matching coordinates)
    for (const orig of circlesSnapshotBefore) {
      expect(
        frameAfterClick.circles.some(
          (c) => Math.abs(c.x - orig.x) < 1e-6 && Math.abs(c.y - orig.y) < 1e-6,
        ),
      ).toBe(true);
    }

    // Now type into the in-graph search input
    const frameCountBeforeSearch = frames.length;
    const searchInput = screen.getByTestId('graph-search-input');
    fireEvent.change(searchInput, { target: { value: 'repo-1' } });

    // Typing in search should trigger a single redraw, NOT re-run layout or reset viewport/coordinates
    expect(stepSpy.mock.calls.length).toBe(initialStepCalls);
    expect(frames.length).toBeGreaterThan(frameCountBeforeSearch);

    const frameAfterSearch = frames[frames.length - 1];
    expect(frameAfterSearch.translate).toEqual([txBefore, tyBefore]);
    expect(frameAfterSearch.viewportScale).toBeCloseTo(scaleBefore, 6);
    for (const orig of circlesSnapshotBefore) {
      expect(
        frameAfterSearch.circles.some(
          (c) => Math.abs(c.x - orig.x) < 1e-6 && Math.abs(c.y - orig.y) < 1e-6,
        ),
      ).toBe(true);
    }
  });

  it('expands a folded graph when jumping to a related repository hidden by the current filters', () => {
    const makeGraphNode = (id: number): StarGraphNode => ({
      id: `repo:${id}`,
      kind: 'repository',
      label: `repo-${id}`,
      subtitle: `acme/repo-${id}`,
      repoId: id,
      color: '#3b82f6',
      radius: 10,
      degree: 1,
      clusterId: 'cat-ai',
      stars: 100 * id,
      isOrphan: false,
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
    });
    const anchor = makeRepo(1, { custom_category: 'AI' });
    const related = makeRepo(2, { custom_category: 'AI' });
    const fillers = Array.from({ length: 1499 }, (_, index) =>
      makeRepo(index + 3, {
        custom_category: undefined,
        custom_tags: [],
        topics: [],
        language: undefined,
      }),
    );
    const repositories = [anchor, related, ...fillers];
    expect(repositories).toHaveLength(starGraph.DEFAULT_AUTO_FOLD_THRESHOLD + 1);

    const buildSpy = vi
      .spyOn(starGraph, 'buildStarGraphData')
      .mockImplementation((_repos, _categories, options) => ({
        nodes: options?.expandAll ? [makeGraphNode(1), makeGraphNode(2)] : [makeGraphNode(1)],
        edges: [],
        clusters: [],
        totalRepositories: repositories.length,
        displayedRepositories: options?.expandAll ? 2 : 1,
        isFolded: false,
        orphanCount: 0,
        neighborsByNodeId: {},
      }));

    render(<RepositoryGraphView repositories={repositories} categories={categories} />);

    const canvas = screen.getByTestId('repository-graph-view').querySelector('canvas');
    expect(canvas).not.toBeNull();
    if (!canvas) return;
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      bottom: 600,
      right: 960,
      width: 960,
      height: 600,
      toJSON: () => ({}),
    });

    fireEvent.pointerDown(canvas, { clientX: 480, clientY: 300 });
    fireEvent.pointerUp(canvas, { clientX: 480, clientY: 300 });

    const drawer = screen.getByTestId('graph-node-drawer');
    expect(within(drawer).getByRole('heading', { level: 3 })).toHaveTextContent('repo-1');
    expect(screen.getByTestId('related-repo-hidden-badge-2')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /acme\/repo-2/ }));

    expect(buildSpy.mock.calls.at(-1)?.[2]?.expandAll).toBe(true);
    expect(
      within(screen.getByTestId('graph-node-drawer')).getByRole('heading', { level: 3 }),
    ).toHaveTextContent('repo-2');
  });
});

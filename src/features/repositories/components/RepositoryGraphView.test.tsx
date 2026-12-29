import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Category, Repository } from '../../../types';
import * as starGraph from '../application/starGraph';
import type { StarGraphNode } from '../application/starGraph';
import { RepositoryGraphView } from './RepositoryGraphView';
import {
  assertContinuousHeadingHierarchy,
  assertUniqueNamedLandmarks,
} from '../../../test/landmarkHeadingHelpers';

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
    expect(within(drawer).getByRole('heading', { level: 2 })).toHaveTextContent('repo-1');
    expect(screen.getByTestId('related-repo-hidden-badge-2')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /acme\/repo-2/ }));

    expect(buildSpy.mock.calls.at(-1)?.[2]?.expandAll).toBe(true);
    expect(
      within(screen.getByTestId('graph-node-drawer')).getByRole('heading', { level: 2 }),
    ).toHaveTextContent('repo-2');
  });

  it('supports keyboard navigation, single-pointer panning, node directory, ARIA toggle states, hoverable tooltip, and named drawer landmarks', () => {
    const repoA = makeRepo(1, { name: 'alpha', full_name: 'acme/alpha', custom_category: 'cat-1' });
    const repoB = makeRepo(2, { name: 'beta', full_name: 'acme/beta', custom_category: 'cat-2' });
    const categories: Category[] = [
      { id: 'cat-1', name: 'Frontend', icon: 'code', keywords: [] },
      { id: 'cat-2', name: 'Backend', icon: 'server', keywords: [] },
    ];

    const { container } = render(
      <div>
        <h1>Stars</h1>
        <RepositoryGraphView repositories={[repoA, repoB]} categories={categories} />
      </div>,
    );

    const canvas = screen.getByTestId('repository-graph-canvas');
    expect(canvas).toHaveAttribute('tabindex', '0');
    expect(canvas).toHaveAttribute('role', 'application');
    expect(canvas.getAttribute('aria-label')).toBeTruthy();
    const describedBy = canvas.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)).not.toBeNull();

    // Live region exists without role="status"
    const liveRegion = screen.getByTestId('graph-live-announcement');
    expect(liveRegion).toHaveAttribute('aria-live', 'polite');
    expect(liveRegion).not.toHaveAttribute('role', 'status');

    // Single-pointer pan buttons exist and are enabled
    expect(screen.getByRole('button', { name: /向上平移|Pan up/i })).toBeEnabled();
    expect(screen.getByRole('button', { name: /向下平移|Pan down/i })).toBeEnabled();
    expect(screen.getByRole('button', { name: /向左平移|Pan left/i })).toBeEnabled();
    expect(screen.getByRole('button', { name: /向右平移|Pan right/i })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: /向右平移|Pan right/i }));

    // Legend toggle button follows WAI-ARIA Disclosure pattern (aria-expanded + aria-controls, no aria-pressed)
    const legendBtn = screen.getByRole('button', { name: /图例|legend/i });
    expect(legendBtn).toHaveAttribute('aria-expanded', 'false');
    expect(legendBtn).not.toHaveAttribute('aria-pressed');
    fireEvent.click(legendBtn);
    expect(legendBtn).toHaveAttribute('aria-expanded', 'true');
    expect(legendBtn).not.toHaveAttribute('aria-pressed');
    const legendControlsId = legendBtn.getAttribute('aria-controls');
    expect(legendControlsId).toBeTruthy();
    expect(document.getElementById(legendControlsId!)).toHaveAttribute('role', 'region');

    // Cluster filter group & aria-pressed
    const clusterGroup = screen.getByRole('group', { name: /按聚类筛选|Filter by cluster/i });
    const allClustersBtn = within(clusterGroup).getByRole('button', {
      name: /全部聚类|All clusters/i,
    });
    expect(allClustersBtn).toHaveAttribute('aria-pressed', 'true');

    // Keyboard cycle node with ']', shows hoverable tooltip (without pointer-events-none) and announces
    fireEvent.keyDown(canvas, { key: ']' });
    const tooltip = screen.getByRole('tooltip');
    expect(tooltip.className).not.toContain('pointer-events-none');
    expect(liveRegion.textContent).not.toBe('');

    // Escape dismisses tooltip
    fireEvent.keyDown(canvas, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    // Enter selects focused node and opens named drawer with h2/h3 hierarchy
    fireEvent.keyDown(canvas, { key: ']' });
    fireEvent.keyDown(canvas, { key: 'Enter' });
    const drawer = screen.getByTestId('graph-node-drawer');
    expect(drawer.getAttribute('aria-label')).toBeTruthy();
    assertUniqueNamedLandmarks(container);
    assertContinuousHeadingHierarchy(container);

    // Node directory toggle follows WAI-ARIA Disclosure pattern (aria-expanded + aria-controls, no aria-pressed)
    const dirBtn = screen.getByTestId('graph-node-directory-toggle');
    expect(dirBtn).toHaveAttribute('aria-expanded', 'false');
    expect(dirBtn).not.toHaveAttribute('aria-pressed');
    fireEvent.click(dirBtn);
    expect(dirBtn).toHaveAttribute('aria-expanded', 'true');
    expect(dirBtn).not.toHaveAttribute('aria-pressed');
    const directory = screen.getByTestId('graph-node-directory');
    const nodeButtons = within(directory).getAllByRole('button');
    expect(nodeButtons.length).toBeGreaterThan(1);
  });
});

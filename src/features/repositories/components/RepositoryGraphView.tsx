import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Compass,
  ExternalLink,
  Info,
  Maximize2,
  Network,
  Search,
  Sparkles,
  Star,
  Unlink,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { Category, Repository } from '../../../types';
import { useT } from '../../../i18n/useT';
import { formatNumber } from '../../../i18n/format';
import { useAppStore } from '../../../store/useAppStore';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import {
  buildStarGraphData,
  computeGraphBounds,
  findRelatedRepositoriesInGraph,
  stepStarGraphLayout,
  type StarGraphNode,
} from '../application/starGraph';

export interface RepositoryGraphViewProps {
  repositories: Repository[];
  categories: Category[];
  onFindSimilar?: (repo: Repository) => void;
  onSelectCategory?: (categoryId: string) => void;
  onSwitchToGrid?: () => void;
}

interface ViewportTransform {
  x: number;
  y: number;
  scale: number;
}

const MIN_SCALE = 0.22;
const MAX_SCALE = 3.2;
const MAX_LAYOUT_TICKS = 180;

export const RepositoryGraphView: React.FC<RepositoryGraphViewProps> = ({
  repositories,
  categories,
  onFindSimilar,
  onSelectCategory,
  onSwitchToGrid,
}) => {
  const t = useT('repositories');
  const language = useAppStore((s) => s.language);

  const [includeCategoryEdges, setIncludeCategoryEdges] = useState(true);
  const [includeTagEdges, setIncludeTagEdges] = useState(true);
  const [includeTopicEdges, setIncludeTopicEdges] = useState(true);
  const [includeLanguageEdges, setIncludeLanguageEdges] = useState(false);
  const [selectedClusterId, setSelectedClusterId] = useState<string | null>(null);
  const [orphansOnly, setOrphansOnly] = useState(false);
  const [expandAll, setExpandAll] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [showLegend, setShowLegend] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [hoveredNode, setHoveredNode] = useState<{
    node: StarGraphNode;
    screenX: number;
    screenY: number;
  } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<ViewportTransform>({ x: 0, y: 0, scale: 1 });
  const sizeRef = useRef<{ width: number; height: number }>({ width: 960, height: 600 });
  const isDraggingRef = useRef(false);
  const dragMovedRef = useRef(false);
  const dragStartRef = useRef<{ x: number; y: number; vx: number; vy: number }>({
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
  });
  const rafRef = useRef<number | null>(null);
  const tickCountRef = useRef(0);
  const hoveredNodeIdRef = useRef<string | null>(null);

  const repoById = useMemo(() => {
    const map = new Map<number, Repository>();
    for (const repo of repositories) {
      map.set(repo.id, repo);
    }
    return map;
  }, [repositories]);

  const categoryNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const cat of categories) {
      map.set(cat.id, cat.name);
    }
    return map;
  }, [categories]);

  const graphData = useMemo(
    () =>
      buildStarGraphData(repositories, categories, {
        includeCategoryEdges,
        includeTagEdges,
        includeTopicEdges,
        includeLanguageEdges,
        selectedClusterId,
        orphansOnly,
        expandAll,
      }),
    [
      repositories,
      categories,
      includeCategoryEdges,
      includeTagEdges,
      includeTopicEdges,
      includeLanguageEdges,
      selectedClusterId,
      orphansOnly,
      expandAll,
    ],
  );

  // Mutable working nodes ref for smooth 2D force simulation without React re-renders
  const simNodesRef = useRef<StarGraphNode[]>([]);
  const simNodeMapRef = useRef<Map<string, StarGraphNode>>(new Map());

  useEffect(() => {
    const cloned = graphData.nodes.map((node) => ({ ...node }));
    simNodesRef.current = cloned;
    const map = new Map<string, StarGraphNode>();
    for (const node of cloned) {
      map.set(node.id, node);
    }
    simNodeMapRef.current = map;
    tickCountRef.current = 0;

    setSelectedNodeId((prev) => (prev && !map.has(prev) ? null : prev));
  }, [graphData]);

  const normalizedSearch = searchQuery.trim().toLowerCase();
  const matchedNodeIds = useMemo(() => {
    if (!normalizedSearch) return new Set<string>();
    const matches = new Set<string>();
    for (const node of graphData.nodes) {
      if (
        node.label.toLowerCase().includes(normalizedSearch) ||
        (node.subtitle && node.subtitle.toLowerCase().includes(normalizedSearch))
      ) {
        matches.add(node.id);
      }
    }
    return matches;
  }, [graphData.nodes, normalizedSearch]);

  const highlightNodeIds = useMemo(() => {
    const active = new Set<string>();
    if (selectedNodeId) {
      active.add(selectedNodeId);
      const neighbors = graphData.neighborsByNodeId[selectedNodeId] ?? [];
      for (const neighborId of neighbors) {
        active.add(neighborId);
      }
    }
    if (matchedNodeIds.size > 0) {
      for (const id of matchedNodeIds) {
        active.add(id);
      }
    }
    return active;
  }, [selectedNodeId, matchedNodeIds, graphData.neighborsByNodeId]);

  const selectedNodeIdRef = useRef<string | null>(selectedNodeId);
  const matchedNodeIdsRef = useRef<Set<string>>(matchedNodeIds);
  const highlightNodeIdsRef = useRef<Set<string>>(highlightNodeIds);
  const edgesRef = useRef(graphData.edges);

  useEffect(() => {
    selectedNodeIdRef.current = selectedNodeId;
    matchedNodeIdsRef.current = matchedNodeIds;
    highlightNodeIdsRef.current = highlightNodeIds;
    edgesRef.current = graphData.edges;
  }, [selectedNodeId, matchedNodeIds, highlightNodeIds, graphData.edges]);

  const renderCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const { width, height } = sizeRef.current;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetWidth = Math.max(1, Math.floor(width * dpr));
    const targetHeight = Math.max(1, Math.floor(height * dpr));
    if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
      canvas.width = targetWidth;
      canvas.height = targetHeight;
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    const isDark = document.documentElement.classList.contains('dark');
    const edgeColor = isDark ? 'rgba(148, 163, 184, 0.22)' : 'rgba(100, 116, 139, 0.22)';
    const edgeHighlightColor = isDark ? 'rgba(96, 165, 250, 0.72)' : 'rgba(37, 99, 235, 0.65)';
    const labelColor = isDark ? '#e2e8f0' : '#1e293b';
    const subtleStroke = isDark ? 'rgba(15, 23, 42, 0.85)' : 'rgba(255, 255, 255, 0.9)';

    const { x: vx, y: vy, scale } = viewportRef.current;
    ctx.translate(width / 2 + vx, height / 2 + vy);
    ctx.scale(scale, scale);

    const nodes = simNodesRef.current;
    const nodeMap = simNodeMapRef.current;
    const edges = edgesRef.current;
    const activeSelectedNodeId = selectedNodeIdRef.current;
    const activeMatchedNodeIds = matchedNodeIdsRef.current;
    const activeHighlightNodeIds = highlightNodeIdsRef.current;
    const hasFilterHighlight = Boolean(activeSelectedNodeId) || activeMatchedNodeIds.size > 0;

    // Draw edges
    ctx.lineCap = 'round';
    for (let i = 0; i < edges.length; i += 1) {
      const edge = edges[i];
      const source = nodeMap.get(edge.source);
      const target = nodeMap.get(edge.target);
      if (!source || !target) continue;

      const isEdgeHighlighted =
        activeSelectedNodeId != null &&
        (edge.source === activeSelectedNodeId || edge.target === activeSelectedNodeId);

      ctx.beginPath();
      ctx.moveTo(source.x, source.y);
      ctx.lineTo(target.x, target.y);
      ctx.lineWidth = isEdgeHighlighted ? 1.8 / Math.sqrt(scale) : 0.9 / Math.sqrt(scale);
      ctx.strokeStyle = isEdgeHighlighted
        ? edgeHighlightColor
        : hasFilterHighlight
          ? isDark
            ? 'rgba(148, 163, 184, 0.06)'
            : 'rgba(100, 116, 139, 0.07)'
          : edgeColor;
      ctx.stroke();
    }

    // Draw nodes
    const showAllLabels = scale >= 1.15 || nodes.length <= 45;
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      const isSelected = node.id === activeSelectedNodeId;
      const isHovered = node.id === hoveredNodeIdRef.current;
      const isMatched = activeMatchedNodeIds.has(node.id);
      const isHighlighted = !hasFilterHighlight || activeHighlightNodeIds.has(node.id);

      ctx.globalAlpha = isHighlighted ? 1 : 0.16;

      // Halo for selected / matched / hovered nodes
      if (isSelected || isMatched || isHovered) {
        ctx.beginPath();
        ctx.arc(node.x, node.y, node.radius + 4.5, 0, Math.PI * 2);
        ctx.fillStyle = isSelected
          ? 'rgba(59, 130, 246, 0.28)'
          : isMatched
            ? 'rgba(245, 158, 11, 0.32)'
            : 'rgba(148, 163, 184, 0.25)';
        ctx.fill();
      }

      ctx.beginPath();
      if (node.kind === 'category') {
        // Rounded diamond / hexagon-like square for category hubs
        const r = node.radius;
        ctx.moveTo(node.x, node.y - r);
        ctx.lineTo(node.x + r, node.y);
        ctx.lineTo(node.x, node.y + r);
        ctx.lineTo(node.x - r, node.y);
        ctx.closePath();
      } else {
        ctx.arc(node.x, node.y, node.radius, 0, Math.PI * 2);
      }

      ctx.fillStyle = node.color;
      ctx.fill();
      ctx.lineWidth = isSelected ? 2.4 : 1.2;
      ctx.strokeStyle = isSelected ? '#2563eb' : subtleStroke;
      ctx.stroke();

      const shouldDrawLabel =
        isSelected ||
        isHovered ||
        isMatched ||
        node.kind === 'category' ||
        (node.kind !== 'repository' && scale >= 0.72) ||
        (showAllLabels && isHighlighted);

      if (shouldDrawLabel) {
        const fontSize = node.kind === 'category' ? 12 : 10.5;
        ctx.font = `${node.kind === 'category' || isSelected ? '600 ' : '500 '}${fontSize / Math.max(0.7, Math.sqrt(scale))}px system-ui, -apple-system, sans-serif`;
        ctx.fillStyle = labelColor;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        const displayLabel = node.label.length > 22 ? `${node.label.slice(0, 20)}...` : node.label;
        ctx.fillText(displayLabel, node.x, node.y + node.radius + 3);
      }
    }

    ctx.globalAlpha = 1;
    ctx.restore();
  }, []);

  const fitToCanvas = useCallback(() => {
    const nodes = simNodesRef.current;
    if (nodes.length === 0) return;
    const { width, height } = sizeRef.current;
    const bounds = computeGraphBounds(nodes);
    const pad = 56;
    const scaleX = (width - pad * 2) / bounds.width;
    const scaleY = (height - pad * 2) / bounds.height;
    const nextScale = Math.max(MIN_SCALE, Math.min(1.4, Math.min(scaleX, scaleY)));
    viewportRef.current = {
      x: -bounds.centerX * nextScale,
      y: -bounds.centerY * nextScale,
      scale: nextScale,
    };
    renderCanvas();
  }, [renderCanvas]);

  const centerOnNode = useCallback(
    (nodeId: string) => {
      const node = simNodeMapRef.current.get(nodeId);
      if (!node) return;
      const nextScale = Math.max(viewportRef.current.scale, 1.05);
      viewportRef.current = {
        x: -node.x * nextScale,
        y: -node.y * nextScale,
        scale: nextScale,
      };
      renderCanvas();
    },
    [renderCanvas],
  );

  // Observe container size
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const updateSize = () => {
      const rect = container.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        sizeRef.current = { width: rect.width, height: rect.height };
        renderCanvas();
      }
    };

    updateSize();
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(updateSize);
      observer.observe(container);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', updateSize);
    return () => window.removeEventListener('resize', updateSize);
  }, [renderCanvas]);

  // Run force-directed layout animation loop with convergence auto-stop
  useEffect(() => {
    if (rafRef.current != null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }

    const nodes = simNodesRef.current;
    if (nodes.length === 0) {
      renderCanvas();
      return;
    }

    // Run a small initial burst synchronously so the first frame is already settled
    if (!orphansOnly) {
      const warmupTicks = Math.min(28, nodes.length > 400 ? 14 : 28);
      for (let i = 0; i < warmupTicks; i += 1) {
        stepStarGraphLayout(nodes, graphData.edges);
      }
      tickCountRef.current = warmupTicks;
    }
    fitToCanvas();

    if (orphansOnly) {
      return;
    }

    let cancelled = false;
    const step = () => {
      if (cancelled) return;
      const result = stepStarGraphLayout(simNodesRef.current, graphData.edges);
      tickCountRef.current += 1;
      renderCanvas();
      if (tickCountRef.current < MAX_LAYOUT_TICKS && result.maxDisplacement > 0.16) {
        rafRef.current = requestAnimationFrame(step);
      } else {
        rafRef.current = null;
      }
    };

    rafRef.current = requestAnimationFrame(step);
    return () => {
      cancelled = true;
      if (rafRef.current != null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [graphData, orphansOnly, fitToCanvas, renderCanvas]);

  // Re-render when selection or search highlight changes
  useEffect(() => {
    renderCanvas();
  }, [renderCanvas, selectedNodeId, matchedNodeIds, highlightNodeIds]);

  const screenToWorld = useCallback((clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0, localX: 0, localY: 0 };
    const rect = canvas.getBoundingClientRect();
    const localX = clientX - rect.left;
    const localY = clientY - rect.top;
    const { width, height } = sizeRef.current;
    const { x: vx, y: vy, scale } = viewportRef.current;
    return {
      x: (localX - width / 2 - vx) / scale,
      y: (localY - height / 2 - vy) / scale,
      localX,
      localY,
    };
  }, []);

  const hitTestNode = useCallback((worldX: number, worldY: number): StarGraphNode | null => {
    const nodes = simNodesRef.current;
    const hitPad = 6 / Math.max(0.5, viewportRef.current.scale);
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      const node = nodes[i];
      const dx = worldX - node.x;
      const dy = worldY - node.y;
      const r = node.radius + hitPad;
      if (dx * dx + dy * dy <= r * r) {
        return node;
      }
    }
    return null;
  }, []);

  const handleWheel = useCallback(
    (event: React.WheelEvent<HTMLCanvasElement>) => {
      event.preventDefault();
      const { localX, localY } = screenToWorld(event.clientX, event.clientY);
      const { width, height } = sizeRef.current;
      const vp = viewportRef.current;
      const factor = event.deltaY < 0 ? 1.12 : 0.89;
      const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, vp.scale * factor));
      const worldX = (localX - width / 2 - vp.x) / vp.scale;
      const worldY = (localY - height / 2 - vp.y) / vp.scale;
      viewportRef.current = {
        x: localX - width / 2 - worldX * nextScale,
        y: localY - height / 2 - worldY * nextScale,
        scale: nextScale,
      };
      renderCanvas();
    },
    [renderCanvas, screenToWorld],
  );

  const handlePointerDown = useCallback((event: React.PointerEvent<HTMLCanvasElement>) => {
    isDraggingRef.current = true;
    dragMovedRef.current = false;
    dragStartRef.current = {
      x: event.clientX,
      y: event.clientY,
      vx: viewportRef.current.x,
      vy: viewportRef.current.y,
    };
  }, []);

  const handlePointerMove = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      if (isDraggingRef.current) {
        const dx = event.clientX - dragStartRef.current.x;
        const dy = event.clientY - dragStartRef.current.y;
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
          dragMovedRef.current = true;
        }
        viewportRef.current = {
          ...viewportRef.current,
          x: dragStartRef.current.vx + dx,
          y: dragStartRef.current.vy + dy,
        };
        setHoveredNode(null);
        hoveredNodeIdRef.current = null;
        renderCanvas();
        return;
      }

      const { x, y, localX, localY } = screenToWorld(event.clientX, event.clientY);
      const hit = hitTestNode(x, y);
      if (hit) {
        hoveredNodeIdRef.current = hit.id;
        setHoveredNode({ node: hit, screenX: localX, screenY: localY });
      } else if (hoveredNodeIdRef.current !== null) {
        hoveredNodeIdRef.current = null;
        setHoveredNode(null);
      }
      renderCanvas();
    },
    [hitTestNode, renderCanvas, screenToWorld],
  );

  const handlePointerUp = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      const wasDragging = isDraggingRef.current;
      isDraggingRef.current = false;
      if (!wasDragging || dragMovedRef.current) return;

      const { x, y } = screenToWorld(event.clientX, event.clientY);
      const hit = hitTestNode(x, y);
      if (hit) {
        setSelectedNodeId(hit.id);
      } else {
        setSelectedNodeId(null);
      }
    },
    [hitTestNode, screenToWorld],
  );

  const zoomBy = useCallback(
    (factor: number) => {
      const vp = viewportRef.current;
      viewportRef.current = {
        ...vp,
        scale: Math.max(MIN_SCALE, Math.min(MAX_SCALE, vp.scale * factor)),
      };
      renderCanvas();
    },
    [renderCanvas],
  );

  const selectedNode = useMemo(
    () => (selectedNodeId ? (graphData.nodes.find((n) => n.id === selectedNodeId) ?? null) : null),
    [graphData.nodes, selectedNodeId],
  );

  const selectedRepo = useMemo(
    () => (selectedNode?.repoId != null ? (repoById.get(selectedNode.repoId) ?? null) : null),
    [repoById, selectedNode],
  );

  const relatedRepos = useMemo(
    () => (selectedRepo ? findRelatedRepositoriesInGraph(selectedRepo, repositories, 6) : []),
    [repositories, selectedRepo],
  );

  const connectedHubRepos = useMemo(() => {
    if (!selectedNode || selectedNode.kind === 'repository') return [];
    const neighbors = graphData.neighborsByNodeId[selectedNode.id] ?? [];
    const results: Repository[] = [];
    for (const neighborId of neighbors) {
      const node = graphData.nodes.find((n) => n.id === neighborId);
      if (node?.repoId != null) {
        const repo = repoById.get(node.repoId);
        if (repo) results.push(repo);
      }
    }
    return results
      .sort((a, b) => (b.stargazers_count ?? 0) - (a.stargazers_count ?? 0))
      .slice(0, 12);
  }, [graphData.neighborsByNodeId, graphData.nodes, repoById, selectedNode]);

  if (repositories.length === 0) {
    return (
      <div
        data-testid="repository-graph-empty"
        className="flex min-h-[420px] flex-col items-center justify-center rounded-xl border border-subtle bg-raised p-8 text-center"
      >
        <Network className="mb-3 size-10 text-tertiary" aria-hidden="true" />
        <p className="text-body-sm font-medium text-foreground">{t('starGraph.empty-title')}</p>
        <p className="mt-1 max-w-md text-caption text-secondary">{t('starGraph.empty-desc')}</p>
        {onSwitchToGrid && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onSwitchToGrid}
            className="mt-4"
          >
            {t('repositoryList.grid-view')}
          </Button>
        )}
      </div>
    );
  }

  return (
    <div
      data-testid="repository-graph-view"
      className="flex flex-col gap-3 rounded-xl border border-subtle bg-raised p-3"
    >
      {/* Top Controls Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-subtle pb-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-56">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-tertiary"
              aria-hidden="true"
            />
            <Input
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder={t('starGraph.search-placeholder')}
              aria-label={t('starGraph.search-placeholder')}
              className="h-8 pl-8 pr-7 text-caption"
              data-testid="graph-search-input"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-tertiary hover:text-foreground"
                aria-label={t('starGraph.close')}
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          <div
            className="flex flex-wrap items-center gap-1"
            role="group"
            aria-label={t('starGraph.edge-dimensions')}
          >
            <Button
              type="button"
              size="sm"
              variant={includeCategoryEdges ? 'secondary' : 'ghost'}
              className="h-7 px-2 text-caption"
              aria-pressed={includeCategoryEdges}
              onClick={() => setIncludeCategoryEdges((v) => !v)}
            >
              {t('starGraph.edge-category')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={includeTagEdges ? 'secondary' : 'ghost'}
              className="h-7 px-2 text-caption"
              aria-pressed={includeTagEdges}
              onClick={() => setIncludeTagEdges((v) => !v)}
            >
              {t('starGraph.edge-tag')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={includeTopicEdges ? 'secondary' : 'ghost'}
              className="h-7 px-2 text-caption"
              aria-pressed={includeTopicEdges}
              onClick={() => setIncludeTopicEdges((v) => !v)}
            >
              {t('starGraph.edge-topic')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={includeLanguageEdges ? 'secondary' : 'ghost'}
              className="h-7 px-2 text-caption"
              aria-pressed={includeLanguageEdges}
              onClick={() => setIncludeLanguageEdges((v) => !v)}
            >
              {t('starGraph.edge-language')}
            </Button>
          </div>

          <Button
            type="button"
            size="sm"
            variant={orphansOnly ? 'primary' : 'outline'}
            className="h-7 gap-1 px-2.5 text-caption"
            aria-pressed={orphansOnly}
            onClick={() => setOrphansOnly((v) => !v)}
            data-testid="graph-orphan-toggle"
          >
            <Unlink className="size-3" aria-hidden="true" />
            <span>{t('starGraph.orphans-only')}</span>
            <span className="rounded-full bg-sunken px-1.5 text-[11px] font-semibold tabular-nums text-foreground">
              {graphData.orphanCount}
            </span>
          </Button>
        </div>

        <div className="flex items-center gap-1">
          <span className="mr-1.5 text-caption text-tertiary tabular-nums">
            {t('starGraph.stats-summary', {
              repos: graphData.displayedRepositories,
              edges: graphData.edges.length,
            })}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            onClick={() => zoomBy(1.22)}
            aria-label={t('starGraph.zoom-in')}
            title={t('starGraph.zoom-in')}
          >
            <ZoomIn className="size-3.5" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            onClick={() => zoomBy(0.82)}
            aria-label={t('starGraph.zoom-out')}
            title={t('starGraph.zoom-out')}
          >
            <ZoomOut className="size-3.5" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            onClick={fitToCanvas}
            aria-label={t('starGraph.fit-canvas')}
            title={t('starGraph.fit-canvas')}
          >
            <Maximize2 className="size-3.5" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant={showLegend ? 'secondary' : 'ghost'}
            size="icon"
            className="size-7"
            onClick={() => setShowLegend((v) => !v)}
            aria-label={t('starGraph.toggle-legend')}
            title={t('starGraph.toggle-legend')}
          >
            <Info className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      </div>

      {/* Cluster Pills */}
      {graphData.clusters.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSelectedClusterId(null)}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-caption transition-colors ${
              selectedClusterId === null
                ? 'border-accent-solid bg-accent-tint font-medium text-accent-text'
                : 'border-subtle bg-paper text-secondary hover:text-foreground'
            }`}
          >
            <span>{t('starGraph.all-clusters')}</span>
            <span className="tabular-nums opacity-75">{graphData.totalRepositories}</span>
          </button>
          {graphData.clusters.slice(0, 12).map((cluster) => {
            const label = cluster.label || t('starGraph.uncategorized-cluster');
            const active = selectedClusterId === cluster.id;
            return (
              <button
                key={cluster.id}
                type="button"
                onClick={() => setSelectedClusterId(active ? null : cluster.id)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-caption transition-colors ${
                  active
                    ? 'border-accent-solid bg-accent-tint font-medium text-accent-text'
                    : 'border-subtle bg-paper text-secondary hover:text-foreground'
                }`}
              >
                <span
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: cluster.color }}
                  aria-hidden="true"
                />
                <span className="max-w-[120px] truncate">{label}</span>
                <span className="tabular-nums opacity-75">{cluster.count}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Folded large-graph banner */}
      {graphData.isFolded && (
        <div
          data-testid="graph-folded-banner"
          className="flex items-center justify-between gap-2 rounded-lg border border-warning/30 bg-warning-tint/60 px-3 py-1.5 text-caption text-foreground"
        >
          <span>
            {t('starGraph.folded-notice', {
              displayed: graphData.displayedRepositories,
              total: graphData.totalRepositories,
            })}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-6 px-2 text-caption"
            onClick={() => setExpandAll(true)}
          >
            {t('starGraph.expand-all')}
          </Button>
        </div>
      )}

      {/* Main Canvas + Right Detail Drawer */}
      <div className="relative flex min-h-[560px] gap-3">
        <div
          ref={containerRef}
          className="relative flex-1 overflow-hidden rounded-lg border border-subtle bg-paper"
        >
          <canvas
            ref={canvasRef}
            data-testid="repository-graph-canvas"
            className="block size-full cursor-grab active:cursor-grabbing"
            onWheel={handleWheel}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerLeave={() => {
              isDraggingRef.current = false;
              hoveredNodeIdRef.current = null;
              setHoveredNode(null);
            }}
          />

          {/* Hover Tooltip */}
          {hoveredNode && (
            <div
              className="pointer-events-none absolute z-20 max-w-xs rounded-lg border border-default bg-raised/95 px-2.5 py-2 text-caption shadow-elev-2 backdrop-blur-xs"
              style={{
                left: Math.min(
                  Math.max(12, hoveredNode.screenX + 14),
                  Math.max(12, sizeRef.current.width - 240),
                ),
                top: Math.min(
                  Math.max(12, hoveredNode.screenY + 14),
                  Math.max(12, sizeRef.current.height - 96),
                ),
              }}
            >
              <div className="flex items-center gap-1.5 font-medium text-foreground">
                <span
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: hoveredNode.node.color }}
                />
                <span className="truncate">{hoveredNode.node.label}</span>
              </div>
              {hoveredNode.node.subtitle && (
                <p className="mt-0.5 truncate text-[11px] text-tertiary">
                  {hoveredNode.node.subtitle}
                </p>
              )}
              <div className="mt-1 flex items-center gap-3 text-[11px] text-secondary tabular-nums">
                {hoveredNode.node.kind === 'repository' && (
                  <span className="inline-flex items-center gap-1">
                    <Star className="size-3 text-warning" aria-hidden="true" />
                    {formatNumber(hoveredNode.node.stars, language)}
                  </span>
                )}
                <span>{t('starGraph.connections-count', { count: hoveredNode.node.degree })}</span>
              </div>
            </div>
          )}

          {/* Optional Legend Overlay */}
          {showLegend && (
            <div className="absolute bottom-3 left-3 z-10 rounded-lg border border-default bg-raised/95 p-2.5 text-caption shadow-elev-1">
              <p className="mb-1.5 font-medium text-foreground">{t('starGraph.legend-title')}</p>
              <ul className="space-y-1 text-secondary">
                <li className="flex items-center gap-2">
                  <span className="inline-block size-2.5 rotate-45 bg-accent-solid" />
                  <span>{t('starGraph.legend-category')}</span>
                </li>
                <li className="flex items-center gap-2">
                  <span className="inline-block size-2.5 rounded-full bg-[#10b981]" />
                  <span>{t('starGraph.legend-tag')}</span>
                </li>
                <li className="flex items-center gap-2">
                  <span className="inline-block size-2.5 rounded-full bg-[#8b5cf6]" />
                  <span>{t('starGraph.legend-topic')}</span>
                </li>
                <li className="flex items-center gap-2">
                  <span className="inline-block size-2.5 rounded-full bg-[#3b82f6]" />
                  <span>{t('starGraph.legend-repo')}</span>
                </li>
              </ul>
            </div>
          )}
        </div>

        {/* Right Detail & Similarity Drawer */}
        {selectedNode && (
          <aside
            data-testid="graph-node-drawer"
            className="flex w-80 shrink-0 flex-col gap-3 overflow-y-auto rounded-lg border border-subtle bg-paper p-3.5"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span
                    className="size-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: selectedNode.color }}
                  />
                  <h3 className="truncate text-body-sm font-semibold text-foreground">
                    {selectedNode.label}
                  </h3>
                </div>
                {selectedNode.subtitle && (
                  <p className="mt-0.5 truncate text-caption text-tertiary">
                    {selectedNode.subtitle}
                  </p>
                )}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-6 shrink-0"
                onClick={() => setSelectedNodeId(null)}
                aria-label={t('starGraph.close')}
              >
                <X className="size-3.5" aria-hidden="true" />
              </Button>
            </div>

            {selectedRepo ? (
              <>
                <p className="line-clamp-4 text-caption leading-relaxed text-secondary">
                  {selectedRepo.ai_summary ||
                    selectedRepo.description ||
                    t('starGraph.no-description')}
                </p>

                <div className="flex flex-wrap items-center gap-2 text-caption text-secondary">
                  <span className="inline-flex items-center gap-1 tabular-nums">
                    <Star className="size-3 text-warning" aria-hidden="true" />
                    {formatNumber(selectedRepo.stargazers_count, language)}
                  </span>
                  {selectedRepo.language && (
                    <span className="rounded bg-sunken px-1.5 py-0.5 text-[11px]">
                      {selectedRepo.language}
                    </span>
                  )}
                  {selectedRepo.custom_category && (
                    <span className="rounded bg-accent-tint px-1.5 py-0.5 text-[11px] text-accent-text">
                      {categoryNameById.get(selectedRepo.custom_category) ??
                        selectedRepo.custom_category}
                    </span>
                  )}
                </div>

                {selectedRepo.custom_tags && selectedRepo.custom_tags.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {selectedRepo.custom_tags.slice(0, 8).map((tag) => (
                      <span
                        key={tag}
                        className="rounded-full border border-subtle bg-raised px-2 py-0.5 text-[11px] text-secondary"
                      >
                        #{tag}
                      </span>
                    ))}
                  </div>
                )}

                <div className="flex flex-wrap gap-1.5 pt-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 gap-1 text-caption"
                    onClick={() =>
                      window.open(selectedRepo.html_url, '_blank', 'noopener,noreferrer')
                    }
                  >
                    <ExternalLink className="size-3" aria-hidden="true" />
                    <span>{t('starGraph.open-github')}</span>
                  </Button>
                  {onFindSimilar && (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="h-7 gap-1 text-caption"
                      onClick={() => onFindSimilar(selectedRepo)}
                    >
                      <Sparkles className="size-3 text-accent-text" aria-hidden="true" />
                      <span>{t('starGraph.find-similar')}</span>
                    </Button>
                  )}
                </div>

                {/* Related Repositories */}
                <div className="mt-1 border-t border-subtle pt-2.5">
                  <h4 className="mb-2 flex items-center gap-1.5 text-caption font-semibold text-foreground">
                    <Compass className="size-3.5 text-accent-text" aria-hidden="true" />
                    <span>{t('starGraph.related-repositories')}</span>
                  </h4>
                  {relatedRepos.length === 0 ? (
                    <p className="text-caption text-tertiary">{t('starGraph.no-related-repos')}</p>
                  ) : (
                    <ul className="space-y-1.5">
                      {relatedRepos.map(({ repository: related, sharedReasons }) => {
                        const targetNodeId = `repo:${related.id}`;
                        return (
                          <li key={related.id}>
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedNodeId(targetNodeId);
                                centerOnNode(targetNodeId);
                              }}
                              className="w-full rounded-md border border-subtle bg-raised px-2.5 py-1.5 text-left transition-colors hover:border-default hover:bg-sunken"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="truncate text-caption font-medium text-foreground">
                                  {related.full_name}
                                </span>
                                <span className="shrink-0 text-[11px] text-tertiary tabular-nums">
                                  ★ {formatNumber(related.stargazers_count, language)}
                                </span>
                              </div>
                              {sharedReasons.length > 0 && (
                                <p className="mt-0.5 truncate text-[11px] text-secondary">
                                  {sharedReasons.join(' · ')}
                                </p>
                              )}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </>
            ) : (
              <>
                <p className="text-caption text-secondary">
                  {t('starGraph.connections-count', { count: selectedNode.degree })}
                </p>
                {selectedNode.kind === 'category' &&
                  selectedNode.categoryId &&
                  onSelectCategory && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 w-fit text-caption"
                      onClick={() => onSelectCategory(selectedNode.categoryId!)}
                    >
                      {t('starGraph.filter-by-category')}
                    </Button>
                  )}
                <div className="border-t border-subtle pt-2.5">
                  <h4 className="mb-2 text-caption font-semibold text-foreground">
                    {t('starGraph.connected-repositories')}
                  </h4>
                  <ul className="space-y-1.5">
                    {connectedHubRepos.map((repo) => {
                      const targetNodeId = `repo:${repo.id}`;
                      return (
                        <li key={repo.id}>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedNodeId(targetNodeId);
                              centerOnNode(targetNodeId);
                            }}
                            className="w-full rounded-md border border-subtle bg-raised px-2.5 py-1.5 text-left transition-colors hover:border-default hover:bg-sunken"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate text-caption font-medium text-foreground">
                                {repo.full_name}
                              </span>
                              <span className="shrink-0 text-[11px] text-tertiary tabular-nums">
                                ★ {formatNumber(repo.stargazers_count, language)}
                              </span>
                            </div>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              </>
            )}
          </aside>
        )}
      </div>
    </div>
  );
};

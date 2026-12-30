import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  Compass,
  ExternalLink,
  Info,
  List,
  Maximize2,
  Network,
  RotateCcw,
  Search,
  Sparkles,
  Star,
  Unlink,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import type { Category, Repository } from '../../../types';
import { useT } from '../../../i18n/useT';
import { formatNumber } from '../../../i18n/format';
import { useAppStore } from '../../../store/useAppStore';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import {
  buildStarGraphData,
  computeGraphBounds,
  createStarGraphLayoutContext,
  DEFAULT_AUTO_FOLD_THRESHOLD,
  findRelatedRepositoriesInGraph,
  stepStarGraphLayout,
  type StarGraphLayoutContext,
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
const PAN_STEP = 64;
const HOVER_HIDE_DELAY_MS = 220;

export const RepositoryGraphView: React.FC<RepositoryGraphViewProps> = ({
  repositories,
  categories,
  onFindSimilar,
  onSelectCategory,
  onSwitchToGrid,
}) => {
  const t = useT('repositories');
  const { language, themeMode, systemTheme } = useAppStore(
    useShallow((s) => ({
      language: s.language,
      themeMode: s.themeMode,
      systemTheme: s.systemTheme,
    })),
  );
  const isDark = themeMode === 'dark' || (themeMode === 'system' && systemTheme === 'dark');

  const [includeCategoryEdges, setIncludeCategoryEdges] = useState(true);
  const [includeTagEdges, setIncludeTagEdges] = useState(true);
  const [includeTopicEdges, setIncludeTopicEdges] = useState(true);
  const [includeLanguageEdges, setIncludeLanguageEdges] = useState(false);
  const [selectedClusterId, setSelectedClusterId] = useState<string | null>(null);
  const [orphansOnly, setOrphansOnly] = useState(false);
  const [expandAll, setExpandAll] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const [showLegend, setShowLegend] = useState(false);
  const [showNodeDirectory, setShowNodeDirectory] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');

  const canvasInstructionsId = useId();
  const legendId = useId();
  const nodeDirectoryId = useId();

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const hoverPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const hoverHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isTooltipHoveredRef = useRef(false);
  const canvasRectRef = useRef<{ left: number; top: number } | null>(null);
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
  const renderRafRef = useRef<number | null>(null);
  const tickCountRef = useRef(0);
  const hoveredNodeIdRef = useRef<string | null>(null);
  const focusedNodeIdRef = useRef<string | null>(null);
  const isDarkRef = useRef(isDark);
  const layoutContextRef = useRef<StarGraphLayoutContext | null>(null);
  const pendingFocusNodeIdRef = useRef<string | null>(null);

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

  const graphNodeById = useMemo(() => {
    const map = new Map<string, StarGraphNode>();
    for (const node of graphData.nodes) {
      map.set(node.id, node);
    }
    return map;
  }, [graphData.nodes]);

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
    layoutContextRef.current = createStarGraphLayoutContext(cloned, graphData.edges);
    tickCountRef.current = 0;

    const pendingId = pendingFocusNodeIdRef.current;
    if (pendingId && map.has(pendingId)) {
      setSelectedNodeId(pendingId);
    } else {
      setSelectedNodeId((prev) => (prev && !map.has(prev) ? null : prev));
    }
    setFocusedNodeId((prev) => (prev && !map.has(prev) ? null : prev));
    if (hoveredNodeIdRef.current && !map.has(hoveredNodeIdRef.current)) {
      hoveredNodeIdRef.current = null;
      setHoveredNodeId(null);
    }
  }, [graphData]);

  const normalizedSearch = searchQuery.trim().toLowerCase();
  const matchedNodeIdList = useMemo(() => {
    if (!normalizedSearch) return [];
    const matches: string[] = [];
    for (const node of graphData.nodes) {
      if (
        node.label.toLowerCase().includes(normalizedSearch) ||
        (node.subtitle && node.subtitle.toLowerCase().includes(normalizedSearch))
      ) {
        matches.push(node.id);
      }
    }
    return matches;
  }, [graphData.nodes, normalizedSearch]);

  const matchedNodeIds = useMemo(() => new Set(matchedNodeIdList), [matchedNodeIdList]);

  useEffect(() => {
    setActiveMatchIndex(0);
  }, [normalizedSearch]);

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
    focusedNodeIdRef.current = focusedNodeId;
    matchedNodeIdsRef.current = matchedNodeIds;
    highlightNodeIdsRef.current = highlightNodeIds;
    edgesRef.current = graphData.edges;
    isDarkRef.current = isDark;
  }, [selectedNodeId, focusedNodeId, matchedNodeIds, highlightNodeIds, graphData.edges, isDark]);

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

    const dark = isDarkRef.current;
    const edgeColor = dark ? 'rgba(148, 163, 184, 0.22)' : 'rgba(100, 116, 139, 0.22)';
    const dimmedEdgeColor = dark ? 'rgba(148, 163, 184, 0.06)' : 'rgba(100, 116, 139, 0.07)';
    const edgeHighlightColor = dark ? 'rgba(96, 165, 250, 0.72)' : 'rgba(37, 99, 235, 0.65)';
    const labelColor = dark ? '#e2e8f0' : '#1e293b';
    const subtleStroke = dark ? 'rgba(15, 23, 42, 0.85)' : 'rgba(255, 255, 255, 0.9)';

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
    const invSqrtScale = 1 / Math.sqrt(scale);

    // Draw edges in 2 batched strokes (normal/dimmed + highlighted)
    ctx.lineCap = 'round';
    ctx.beginPath();
    let hasNormalEdges = false;
    let hasHighlightedEdges = false;
    for (let i = 0; i < edges.length; i += 1) {
      const edge = edges[i];
      const isEdgeHighlighted =
        activeSelectedNodeId != null &&
        (edge.source === activeSelectedNodeId || edge.target === activeSelectedNodeId);
      if (isEdgeHighlighted) {
        hasHighlightedEdges = true;
        continue;
      }
      const source = nodeMap.get(edge.source);
      const target = nodeMap.get(edge.target);
      if (!source || !target) continue;
      ctx.moveTo(source.x, source.y);
      ctx.lineTo(target.x, target.y);
      hasNormalEdges = true;
    }
    if (hasNormalEdges) {
      ctx.lineWidth = 0.9 * invSqrtScale;
      ctx.strokeStyle = hasFilterHighlight ? dimmedEdgeColor : edgeColor;
      ctx.stroke();
    }

    if (hasHighlightedEdges && activeSelectedNodeId != null) {
      ctx.beginPath();
      for (let i = 0; i < edges.length; i += 1) {
        const edge = edges[i];
        if (edge.source !== activeSelectedNodeId && edge.target !== activeSelectedNodeId) continue;
        const source = nodeMap.get(edge.source);
        const target = nodeMap.get(edge.target);
        if (!source || !target) continue;
        ctx.moveTo(source.x, source.y);
        ctx.lineTo(target.x, target.y);
      }
      ctx.lineWidth = 1.8 * invSqrtScale;
      ctx.strokeStyle = edgeHighlightColor;
      ctx.stroke();
    }

    // Draw nodes
    const showAllLabels = scale >= 1.15 || nodes.length <= 45;
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      const isSelected = node.id === activeSelectedNodeId;
      const isFocused = node.id === focusedNodeIdRef.current;
      const isHovered = node.id === hoveredNodeIdRef.current;
      const isMatched = activeMatchedNodeIds.has(node.id);
      const isHighlighted = !hasFilterHighlight || activeHighlightNodeIds.has(node.id);

      ctx.globalAlpha = isHighlighted ? 1 : 0.16;

      // Halo for selected / focused / matched / hovered nodes
      if (isSelected || isFocused || isMatched || isHovered) {
        ctx.beginPath();
        ctx.arc(node.x, node.y, node.radius + 4.5, 0, Math.PI * 2);
        ctx.fillStyle = isSelected
          ? 'rgba(59, 130, 246, 0.28)'
          : isFocused
            ? 'rgba(245, 158, 11, 0.3)'
            : isMatched
              ? 'rgba(245, 158, 11, 0.32)'
              : 'rgba(148, 163, 184, 0.25)';
        ctx.fill();
      }

      if (isFocused) {
        ctx.beginPath();
        ctx.arc(node.x, node.y, node.radius + 6, 0, Math.PI * 2);
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = dark ? '#fbbf24' : '#1d4ed8';
        ctx.stroke();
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
        isFocused ||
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

  const scheduleRender = useCallback(() => {
    if (renderRafRef.current != null) return;
    renderRafRef.current = requestAnimationFrame(() => {
      renderRafRef.current = null;
      renderCanvas();
    });
  }, [renderCanvas]);

  const clearHoverHideTimer = useCallback(() => {
    if (hoverHideTimerRef.current != null) {
      clearTimeout(hoverHideTimerRef.current);
      hoverHideTimerRef.current = null;
    }
  }, []);

  const scheduleHideHover = useCallback(() => {
    clearHoverHideTimer();
    hoverHideTimerRef.current = setTimeout(() => {
      hoverHideTimerRef.current = null;
      if (isTooltipHoveredRef.current) return;
      if (hoveredNodeIdRef.current !== null) {
        hoveredNodeIdRef.current = null;
        setHoveredNodeId(null);
        scheduleRender();
      }
    }, HOVER_HIDE_DELAY_MS);
  }, [clearHoverHideTimer, scheduleRender]);

  useEffect(() => {
    return () => {
      if (renderRafRef.current != null) {
        cancelAnimationFrame(renderRafRef.current);
        renderRafRef.current = null;
      }
      clearHoverHideTimer();
    };
  }, [clearHoverHideTimer]);

  useEffect(() => {
    if (!hoveredNodeId) return;
    const handleWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        clearHoverHideTimer();
        isTooltipHoveredRef.current = false;
        hoveredNodeIdRef.current = null;
        setHoveredNodeId(null);
        scheduleRender();
      }
    };
    window.addEventListener('keydown', handleWindowKeyDown);
    return () => window.removeEventListener('keydown', handleWindowKeyDown);
  }, [hoveredNodeId, clearHoverHideTimer, scheduleRender]);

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

  const updateTooltipPosition = useCallback((localX: number, localY: number) => {
    hoverPosRef.current = { x: localX, y: localY };
    const el = tooltipRef.current;
    if (!el) return;
    const left = Math.min(Math.max(12, localX + 14), Math.max(12, sizeRef.current.width - 240));
    const top = Math.min(Math.max(12, localY + 14), Math.max(12, sizeRef.current.height - 96));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }, []);

  // Observe container size & keep cached canvas rect fresh
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const refreshRect = () => {
      const canvas = canvasRef.current;
      if (canvas) {
        const cRect = canvas.getBoundingClientRect();
        canvasRectRef.current = { left: cRect.left, top: cRect.top };
      }
    };

    const updateSize = () => {
      const rect = container.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        sizeRef.current = { width: rect.width, height: rect.height };
        refreshRect();
        renderCanvas();
      }
    };

    updateSize();
    window.addEventListener('scroll', refreshRect, { passive: true, capture: true });
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(updateSize);
      observer.observe(container);
      return () => {
        observer.disconnect();
        window.removeEventListener('scroll', refreshRect, { capture: true });
      };
    }
    window.addEventListener('resize', updateSize);
    return () => {
      window.removeEventListener('resize', updateSize);
      window.removeEventListener('scroll', refreshRect, { capture: true });
    };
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

    const layoutCtx = layoutContextRef.current ?? undefined;
    // Run a small initial burst synchronously so the first frame is already settled
    if (!orphansOnly) {
      const warmupTicks = Math.min(28, nodes.length > 400 ? 14 : 28);
      for (let i = 0; i < warmupTicks; i += 1) {
        stepStarGraphLayout(nodes, graphData.edges, { context: layoutCtx });
      }
      tickCountRef.current = warmupTicks;
    }

    const pendingId = pendingFocusNodeIdRef.current;
    if (pendingId && simNodeMapRef.current.has(pendingId)) {
      pendingFocusNodeIdRef.current = null;
      centerOnNode(pendingId);
    } else {
      pendingFocusNodeIdRef.current = null;
      fitToCanvas();
    }

    if (orphansOnly) {
      return;
    }

    let cancelled = false;
    const step = () => {
      if (cancelled) return;
      const result = stepStarGraphLayout(simNodesRef.current, graphData.edges, {
        context: layoutContextRef.current ?? undefined,
      });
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
  }, [graphData, orphansOnly, centerOnNode, fitToCanvas, renderCanvas]);

  // Re-render when selection, focus, search highlight, or theme changes
  useEffect(() => {
    renderCanvas();
  }, [renderCanvas, selectedNodeId, focusedNodeId, matchedNodeIds, highlightNodeIds, isDark]);

  const screenToWorld = useCallback((clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0, localX: 0, localY: 0 };
    let rect = canvasRectRef.current;
    if (!rect) {
      const measured = canvas.getBoundingClientRect();
      rect = { left: measured.left, top: measured.top };
      canvasRectRef.current = rect;
    }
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
    (event: WheelEvent) => {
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
      scheduleRender();
    },
    [scheduleRender, screenToWorld],
  );

  // React 18+ binds onWheel as passive on the document root, so calling
  // preventDefault() inside JSX onWheel triggers Chromium passive-listener
  // errors. Attach a native non-passive wheel listener directly on the canvas.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      canvas.removeEventListener('wheel', handleWheel);
    };
  }, [handleWheel]);

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      clearHoverHideTimer();
      isTooltipHoveredRef.current = false;
      const canvas = canvasRef.current;
      if (canvas) {
        const measured = canvas.getBoundingClientRect();
        canvasRectRef.current = { left: measured.left, top: measured.top };
      }
      isDraggingRef.current = true;
      dragMovedRef.current = false;
      dragStartRef.current = {
        x: event.clientX,
        y: event.clientY,
        vx: viewportRef.current.x,
        vy: viewportRef.current.y,
      };
    },
    [clearHoverHideTimer],
  );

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
        clearHoverHideTimer();
        if (hoveredNodeIdRef.current !== null) {
          hoveredNodeIdRef.current = null;
          setHoveredNodeId(null);
        }
        scheduleRender();
        return;
      }

      const { x, y, localX, localY } = screenToWorld(event.clientX, event.clientY);
      const hit = hitTestNode(x, y);
      if (hit) {
        clearHoverHideTimer();
        updateTooltipPosition(localX, localY);
        if (hit.id !== hoveredNodeIdRef.current) {
          hoveredNodeIdRef.current = hit.id;
          setHoveredNodeId(hit.id);
          scheduleRender();
        }
      } else if (hoveredNodeIdRef.current !== null) {
        scheduleHideHover();
      }
    },
    [
      clearHoverHideTimer,
      hitTestNode,
      scheduleHideHover,
      scheduleRender,
      screenToWorld,
      updateTooltipPosition,
    ],
  );

  const handlePointerUp = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      const wasDragging = isDraggingRef.current;
      isDraggingRef.current = false;
      if (!wasDragging) return;
      if (dragMovedRef.current) {
        if (renderRafRef.current != null) {
          cancelAnimationFrame(renderRafRef.current);
          renderRafRef.current = null;
        }
        renderCanvas();
        return;
      }

      const { x, y } = screenToWorld(event.clientX, event.clientY);
      const hit = hitTestNode(x, y);
      if (hit) {
        setSelectedNodeId(hit.id);
      } else {
        setSelectedNodeId(null);
      }
    },
    [hitTestNode, renderCanvas, screenToWorld],
  );

  const panBy = useCallback(
    (dx: number, dy: number) => {
      if (simNodesRef.current.length === 0) return;
      const vp = viewportRef.current;
      viewportRef.current = {
        ...vp,
        x: vp.x + dx,
        y: vp.y + dy,
      };
      scheduleRender();
    },
    [scheduleRender],
  );

  const zoomBy = useCallback(
    (factor: number) => {
      const vp = viewportRef.current;
      viewportRef.current = {
        ...vp,
        scale: Math.max(MIN_SCALE, Math.min(MAX_SCALE, vp.scale * factor)),
      };
      scheduleRender();
    },
    [scheduleRender],
  );

  const focusNodeByIndex = useCallback(
    (nextIndex: number) => {
      const nodes = simNodesRef.current;
      if (nodes.length === 0) return;
      const wrapped = ((nextIndex % nodes.length) + nodes.length) % nodes.length;
      const target = nodes[wrapped];
      focusedNodeIdRef.current = target.id;
      setFocusedNodeId(target.id);
      const { width, height } = sizeRef.current;
      const { x: vx, y: vy, scale } = viewportRef.current;
      const localX = width / 2 + vx + target.x * scale;
      const localY = height / 2 + vy + target.y * scale;
      clearHoverHideTimer();
      updateTooltipPosition(localX, localY);
      hoveredNodeIdRef.current = target.id;
      setHoveredNodeId(target.id);
      setLiveAnnouncement(
        t('starGraph.announce-node-focused', {
          label: target.label,
          connections: t('starGraph.connections-count', { count: target.degree }),
        }),
      );
      scheduleRender();
    },
    [clearHoverHideTimer, scheduleRender, t, updateTooltipPosition],
  );

  const handleCanvasKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLCanvasElement>) => {
      const nodes = simNodesRef.current;
      if (event.key === 'Escape') {
        event.preventDefault();
        if (hoveredNodeIdRef.current !== null) {
          clearHoverHideTimer();
          isTooltipHoveredRef.current = false;
          hoveredNodeIdRef.current = null;
          setHoveredNodeId(null);
          scheduleRender();
          return;
        }
        setSelectedNodeId(null);
        setFocusedNodeId(null);
        focusedNodeIdRef.current = null;
        scheduleRender();
        return;
      }

      if (nodes.length === 0) return;

      switch (event.key) {
        case 'ArrowUp':
          event.preventDefault();
          panBy(0, PAN_STEP);
          break;
        case 'ArrowDown':
          event.preventDefault();
          panBy(0, -PAN_STEP);
          break;
        case 'ArrowLeft':
          event.preventDefault();
          panBy(PAN_STEP, 0);
          break;
        case 'ArrowRight':
          event.preventDefault();
          panBy(-PAN_STEP, 0);
          break;
        case '+':
        case '=':
          event.preventDefault();
          zoomBy(1.22);
          setLiveAnnouncement(
            t('starGraph.announce-zoom', {
              percent: Math.round(viewportRef.current.scale * 100),
            }),
          );
          break;
        case '-':
        case '_':
          event.preventDefault();
          zoomBy(0.82);
          setLiveAnnouncement(
            t('starGraph.announce-zoom', {
              percent: Math.round(viewportRef.current.scale * 100),
            }),
          );
          break;
        case '0':
          event.preventDefault();
          fitToCanvas();
          setLiveAnnouncement(t('starGraph.announce-fit'));
          break;
        case ']':
        case 'PageDown': {
          event.preventDefault();
          const currentIdx = focusedNodeIdRef.current
            ? nodes.findIndex((n) => n.id === focusedNodeIdRef.current)
            : -1;
          focusNodeByIndex(currentIdx + 1);
          break;
        }
        case '[':
        case 'PageUp': {
          event.preventDefault();
          const currentIdx = focusedNodeIdRef.current
            ? nodes.findIndex((n) => n.id === focusedNodeIdRef.current)
            : 0;
          focusNodeByIndex(currentIdx - 1);
          break;
        }
        case 'Home':
          event.preventDefault();
          focusNodeByIndex(0);
          break;
        case 'End':
          event.preventDefault();
          focusNodeByIndex(nodes.length - 1);
          break;
        case 'Enter':
        case ' ': {
          event.preventDefault();
          const targetId = focusedNodeIdRef.current ?? nodes[0]?.id ?? null;
          if (targetId) {
            const target = simNodeMapRef.current.get(targetId);
            setSelectedNodeId(targetId);
            setFocusedNodeId(targetId);
            focusedNodeIdRef.current = targetId;
            centerOnNode(targetId);
            if (target) {
              setLiveAnnouncement(t('starGraph.announce-node-selected', { label: target.label }));
            }
          }
          break;
        }
        default:
          break;
      }
    },
    [
      centerOnNode,
      clearHoverHideTimer,
      fitToCanvas,
      focusNodeByIndex,
      panBy,
      scheduleRender,
      t,
      zoomBy,
    ],
  );

  const selectedNode = useMemo(
    () => (selectedNodeId ? (graphNodeById.get(selectedNodeId) ?? null) : null),
    [graphNodeById, selectedNodeId],
  );

  const hoveredNode = useMemo(
    () => (hoveredNodeId ? (graphNodeById.get(hoveredNodeId) ?? null) : null),
    [graphNodeById, hoveredNodeId],
  );

  const selectedRepo = useMemo(
    () => (selectedNode?.repoId != null ? (repoById.get(selectedNode.repoId) ?? null) : null),
    [repoById, selectedNode],
  );

  const relatedRepos = useMemo(
    () =>
      selectedRepo
        ? findRelatedRepositoriesInGraph(selectedRepo, repositories, 6, categoryNameById)
        : [],
    [categoryNameById, repositories, selectedRepo],
  );

  const connectedHubRepos = useMemo(() => {
    if (!selectedNode || selectedNode.kind === 'repository') return [];
    const neighbors = graphData.neighborsByNodeId[selectedNode.id] ?? [];
    const results: Repository[] = [];
    for (const neighborId of neighbors) {
      const node = graphNodeById.get(neighborId);
      if (node?.repoId != null) {
        const repo = repoById.get(node.repoId);
        if (repo) results.push(repo);
      }
    }
    return results
      .sort((a, b) => (b.stargazers_count ?? 0) - (a.stargazers_count ?? 0))
      .slice(0, 12);
  }, [graphData.neighborsByNodeId, graphNodeById, repoById, selectedNode]);

  const jumpToMatch = useCallback(
    (index: number) => {
      if (matchedNodeIdList.length === 0) return;
      const wrapped =
        ((index % matchedNodeIdList.length) + matchedNodeIdList.length) % matchedNodeIdList.length;
      const targetId = matchedNodeIdList[wrapped];
      setActiveMatchIndex(wrapped);
      setSelectedNodeId(targetId);
      centerOnNode(targetId);
    },
    [centerOnNode, matchedNodeIdList],
  );

  const handleJumpToRelatedRepo = useCallback(
    (targetNodeId: string) => {
      if (graphNodeById.has(targetNodeId)) {
        setSelectedNodeId(targetNodeId);
        centerOnNode(targetNodeId);
        return;
      }
      pendingFocusNodeIdRef.current = targetNodeId;
      if (orphansOnly) setOrphansOnly(false);
      if (selectedClusterId !== null) setSelectedClusterId(null);
      if (graphData.isFolded || repositories.length > DEFAULT_AUTO_FOLD_THRESHOLD) {
        setExpandAll(true);
      }
    },
    [
      centerOnNode,
      graphData.isFolded,
      graphNodeById,
      orphansOnly,
      repositories.length,
      selectedClusterId,
    ],
  );

  const handleResetGraphFilters = useCallback(() => {
    setOrphansOnly(false);
    setSelectedClusterId(null);
    setSearchQuery('');
  }, []);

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
          <div className="flex items-center gap-1">
            <div className="relative w-56">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-tertiary"
                aria-hidden="true"
              />
              <Input
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && matchedNodeIdList.length > 0) {
                    event.preventDefault();
                    const nextIdx = event.shiftKey
                      ? activeMatchIndex - 1
                      : selectedNodeId === matchedNodeIdList[activeMatchIndex]
                        ? activeMatchIndex + 1
                        : activeMatchIndex;
                    jumpToMatch(nextIdx);
                  }
                }}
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
            {normalizedSearch && (
              <div className="flex items-center gap-0.5 rounded-md border border-subtle bg-paper px-1.5 py-0.5 text-caption text-secondary">
                <span data-testid="graph-search-match-count" className="tabular-nums">
                  {matchedNodeIdList.length > 0
                    ? `${Math.min(activeMatchIndex, matchedNodeIdList.length - 1) + 1}/${matchedNodeIdList.length}`
                    : t('starGraph.search-no-matches')}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-5"
                  disabled={matchedNodeIdList.length === 0}
                  onClick={() => jumpToMatch(activeMatchIndex - 1)}
                  aria-label={t('starGraph.search-prev')}
                  data-testid="graph-search-prev"
                >
                  <ChevronUp className="size-3" aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-5"
                  disabled={matchedNodeIdList.length === 0}
                  onClick={() => jumpToMatch(activeMatchIndex + 1)}
                  aria-label={t('starGraph.search-next')}
                  data-testid="graph-search-next"
                >
                  <ChevronDown className="size-3" aria-hidden="true" />
                </Button>
              </div>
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

        <div className="flex flex-wrap items-center gap-1">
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
            disabled={graphData.nodes.length === 0}
            onClick={() => panBy(0, PAN_STEP)}
            aria-label={t('starGraph.pan-up')}
            title={t('starGraph.pan-up')}
          >
            <ArrowUp className="size-3.5" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            disabled={graphData.nodes.length === 0}
            onClick={() => panBy(0, -PAN_STEP)}
            aria-label={t('starGraph.pan-down')}
            title={t('starGraph.pan-down')}
          >
            <ArrowDown className="size-3.5" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            disabled={graphData.nodes.length === 0}
            onClick={() => panBy(PAN_STEP, 0)}
            aria-label={t('starGraph.pan-left')}
            title={t('starGraph.pan-left')}
          >
            <ArrowLeft className="size-3.5" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            disabled={graphData.nodes.length === 0}
            onClick={() => panBy(-PAN_STEP, 0)}
            aria-label={t('starGraph.pan-right')}
            title={t('starGraph.pan-right')}
          >
            <ArrowRight className="size-3.5" aria-hidden="true" />
          </Button>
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
            variant={showNodeDirectory ? 'secondary' : 'ghost'}
            size="icon"
            className="size-7"
            onClick={() => setShowNodeDirectory((v) => !v)}
            aria-label={t('starGraph.node-directory')}
            aria-expanded={showNodeDirectory}
            aria-controls={nodeDirectoryId}
            title={t('starGraph.node-directory')}
            data-testid="graph-node-directory-toggle"
          >
            <List className="size-3.5" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant={showLegend ? 'secondary' : 'ghost'}
            size="icon"
            className="size-7"
            onClick={() => setShowLegend((v) => !v)}
            aria-label={t('starGraph.toggle-legend')}
            aria-expanded={showLegend}
            aria-controls={legendId}
            title={t('starGraph.toggle-legend')}
          >
            <Info className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      </div>

      {/* Cluster Pills */}
      {graphData.clusters.length > 1 && (
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label={t('starGraph.clusters-group')}
        >
          <button
            type="button"
            aria-pressed={selectedClusterId === null}
            onClick={() => setSelectedClusterId(null)}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-caption transition-colors ${
              selectedClusterId === null
                ? 'border-accent-solid bg-accent-tint font-medium text-accent-text'
                : 'border-subtle bg-paper text-secondary hover:text-foreground'
            }`}
          >
            <span>{t('starGraph.all-clusters')}</span>
            <span className="text-tertiary tabular-nums">{graphData.totalRepositories}</span>
          </button>
          {graphData.clusters.slice(0, 12).map((cluster) => {
            const label = cluster.label || t('starGraph.uncategorized-cluster');
            const active = selectedClusterId === cluster.id;
            return (
              <button
                key={cluster.id}
                type="button"
                aria-pressed={active}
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
                <span className="text-tertiary tabular-nums">{cluster.count}</span>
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
          <p id={canvasInstructionsId} className="sr-only">
            {t('starGraph.keyboard-instructions')}
          </p>
          <div
            aria-live="polite"
            aria-atomic="true"
            className="sr-only"
            data-testid="graph-live-announcement"
          >
            {liveAnnouncement}
          </div>
          <canvas
            ref={canvasRef}
            data-testid="repository-graph-canvas"
            tabIndex={0}
            role="application"
            aria-label={t('starGraph.canvas-label')}
            aria-describedby={canvasInstructionsId}
            className="block size-full cursor-grab active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onKeyDown={handleCanvasKeyDown}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerLeave={() => {
              isDraggingRef.current = false;
              if (hoveredNodeIdRef.current !== null) {
                scheduleHideHover();
              }
            }}
          />

          {/* In-canvas Empty Filter State Overlay */}
          {graphData.nodes.length === 0 && (
            <div
              data-testid="repository-graph-filter-empty"
              className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-paper/90 p-6 text-center"
            >
              <Unlink className="mb-2.5 size-8 text-tertiary" aria-hidden="true" />
              <p className="text-body-sm font-medium text-foreground">
                {orphansOnly
                  ? t('starGraph.no-orphans-title')
                  : t('starGraph.no-filter-nodes-title')}
              </p>
              <p className="mt-1 max-w-sm text-caption text-secondary">
                {orphansOnly ? t('starGraph.no-orphans-desc') : t('starGraph.no-filter-nodes-desc')}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-3 gap-1.5"
                onClick={handleResetGraphFilters}
                data-testid="graph-reset-filters-btn"
              >
                <RotateCcw className="size-3.5" aria-hidden="true" />
                <span>
                  {orphansOnly
                    ? t('starGraph.exit-orphan-filter')
                    : t('starGraph.reset-graph-filters')}
                </span>
              </Button>
            </div>
          )}

          {/* Hover Tooltip (positioned via ref to avoid React re-renders during mouse movement) */}
          {hoveredNode && (
            <div
              ref={tooltipRef}
              role="tooltip"
              data-testid="graph-node-tooltip"
              onMouseEnter={() => {
                isTooltipHoveredRef.current = true;
                clearHoverHideTimer();
              }}
              onMouseLeave={() => {
                isTooltipHoveredRef.current = false;
                scheduleHideHover();
              }}
              className="absolute z-20 max-w-xs rounded-lg border border-default bg-raised/95 px-2.5 py-2 text-caption shadow-elev-2 backdrop-blur-xs"
              style={{
                left: Math.min(
                  Math.max(12, hoverPosRef.current.x + 14),
                  Math.max(12, sizeRef.current.width - 240),
                ),
                top: Math.min(
                  Math.max(12, hoverPosRef.current.y + 14),
                  Math.max(12, sizeRef.current.height - 96),
                ),
              }}
            >
              <div className="flex items-center gap-1.5 font-medium text-foreground">
                <span
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: hoveredNode.color }}
                  aria-hidden="true"
                />
                <span className="truncate">{hoveredNode.label}</span>
              </div>
              {hoveredNode.subtitle && (
                <p className="mt-0.5 truncate text-[11px] text-tertiary">{hoveredNode.subtitle}</p>
              )}
              <div className="mt-1 flex items-center gap-3 text-[11px] text-secondary tabular-nums">
                {hoveredNode.kind === 'repository' && (
                  <span className="inline-flex items-center gap-1">
                    <Star className="size-3 text-warning" aria-hidden="true" />
                    {formatNumber(hoveredNode.stars, language)}
                  </span>
                )}
                <span>{t('starGraph.connections-count', { count: hoveredNode.degree })}</span>
              </div>
            </div>
          )}

          {/* Accessible Node Directory Overlay */}
          {showNodeDirectory && (
            <div
              id={nodeDirectoryId}
              role="region"
              aria-label={t('starGraph.node-directory')}
              data-testid="graph-node-directory"
              className="absolute right-3 top-3 z-20 flex max-h-80 w-64 flex-col rounded-lg border border-default bg-raised/95 p-2.5 text-caption shadow-elev-2"
            >
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="font-medium text-foreground">{t('starGraph.node-directory')}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-5"
                  onClick={() => setShowNodeDirectory(false)}
                  aria-label={t('starGraph.close')}
                >
                  <X className="size-3" aria-hidden="true" />
                </Button>
              </div>
              {graphData.nodes.length === 0 ? (
                <p className="py-2 text-tertiary">{t('starGraph.node-directory-empty')}</p>
              ) : (
                <ul className="space-y-1 overflow-y-auto pr-0.5">
                  {graphData.nodes.map((node) => {
                    const isSelected = node.id === selectedNodeId;
                    return (
                      <li key={node.id}>
                        <button
                          type="button"
                          aria-pressed={isSelected}
                          onClick={() => {
                            setSelectedNodeId(node.id);
                            setFocusedNodeId(node.id);
                            focusedNodeIdRef.current = node.id;
                            centerOnNode(node.id);
                            setLiveAnnouncement(
                              t('starGraph.announce-node-selected', { label: node.label }),
                            );
                          }}
                          className={`flex w-full items-center justify-between gap-2 rounded-md border px-2 py-1 text-left transition-colors ${
                            isSelected
                              ? 'border-accent-solid bg-accent-tint font-medium text-accent-text'
                              : 'border-subtle bg-paper text-foreground hover:bg-sunken'
                          }`}
                        >
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span
                              className="size-2 shrink-0 rounded-full"
                              style={{ backgroundColor: node.color }}
                              aria-hidden="true"
                            />
                            <span className="truncate">{node.label}</span>
                          </span>
                          <span className="shrink-0 text-[11px] text-tertiary tabular-nums">
                            {t('starGraph.connections-count', { count: node.degree })}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}

          {/* Optional Legend Overlay */}
          {showLegend && (
            <div
              id={legendId}
              role="region"
              aria-label={t('starGraph.legend-title')}
              className="absolute bottom-3 left-3 z-10 rounded-lg border border-default bg-raised/95 p-2.5 text-caption shadow-elev-1"
            >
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
            aria-label={t('starGraph.node-drawer-label')}
            className="flex w-80 shrink-0 flex-col gap-3 overflow-y-auto rounded-lg border border-subtle bg-paper p-3.5"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span
                    className="size-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: selectedNode.color }}
                    aria-hidden="true"
                  />
                  <h2 className="truncate text-body-sm font-semibold text-foreground">
                    {selectedNode.label}
                  </h2>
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
                  <h3 className="mb-2 flex items-center gap-1.5 text-caption font-semibold text-foreground">
                    <Compass className="size-3.5 text-accent-text" aria-hidden="true" />
                    <span>{t('starGraph.related-repositories')}</span>
                  </h3>
                  {relatedRepos.length === 0 ? (
                    <p className="text-caption text-tertiary">{t('starGraph.no-related-repos')}</p>
                  ) : (
                    <ul className="space-y-1.5">
                      {relatedRepos.map(({ repository: related, sharedReasons }) => {
                        const targetNodeId = `repo:${related.id}`;
                        const isVisibleInGraph = graphNodeById.has(targetNodeId);
                        return (
                          <li key={related.id}>
                            <button
                              type="button"
                              onClick={() => handleJumpToRelatedRepo(targetNodeId)}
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
                              <div className="mt-0.5 flex items-center justify-between gap-1.5">
                                {sharedReasons.length > 0 && (
                                  <p className="truncate text-[11px] text-secondary">
                                    {sharedReasons.join(' · ')}
                                  </p>
                                )}
                                {!isVisibleInGraph && (
                                  <span
                                    data-testid={`related-repo-hidden-badge-${related.id}`}
                                    className="shrink-0 rounded bg-warning-tint px-1.5 py-0.5 text-[10px] font-medium text-warning"
                                  >
                                    {t('starGraph.folded-or-other-cluster')}
                                  </span>
                                )}
                              </div>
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
                  <h3 className="mb-2 text-caption font-semibold text-foreground">
                    {t('starGraph.connected-repositories')}
                  </h3>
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

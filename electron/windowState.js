'use strict';

/**
 * Main window bounds & maximized state persistence (#978) — pure, testable helpers.
 *
 * Persists `<userData>/window-state.json` independently from `desktop-prefs.json`
 * so existing desktop preference files remain 100% backwards-compatible.
 */

const WINDOW_STATE_FILENAME = 'window-state.json';

const DEFAULT_WINDOW_WIDTH = 1200;
const DEFAULT_WINDOW_HEIGHT = 800;
const MIN_WINDOW_WIDTH = 800;
const MIN_WINDOW_HEIGHT = 600;
const MIN_VISIBLE_WIDTH = 100;
const MIN_VISIBLE_HEIGHT = 80;
const DEFAULT_SAVE_DEBOUNCE_MS = 300;

const DEFAULT_WINDOW_STATE = Object.freeze({
  width: DEFAULT_WINDOW_WIDTH,
  height: DEFAULT_WINDOW_HEIGHT,
  isMaximized: false,
});

function resolveDefaults(defaults = {}) {
  const minWidth =
    typeof defaults.minWidth === 'number' &&
    Number.isFinite(defaults.minWidth) &&
    defaults.minWidth > 0
      ? Math.round(defaults.minWidth)
      : MIN_WINDOW_WIDTH;
  const minHeight =
    typeof defaults.minHeight === 'number' &&
    Number.isFinite(defaults.minHeight) &&
    defaults.minHeight > 0
      ? Math.round(defaults.minHeight)
      : MIN_WINDOW_HEIGHT;
  const defaultWidth =
    typeof defaults.width === 'number' &&
    Number.isFinite(defaults.width) &&
    defaults.width >= minWidth
      ? Math.round(defaults.width)
      : DEFAULT_WINDOW_WIDTH;
  const defaultHeight =
    typeof defaults.height === 'number' &&
    Number.isFinite(defaults.height) &&
    defaults.height >= minHeight
      ? Math.round(defaults.height)
      : DEFAULT_WINDOW_HEIGHT;
  return { defaultWidth, defaultHeight, minWidth, minHeight };
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * @param {string} userDataPath value of `app.getPath('userData')`
 * @param {{ join: (...parts: string[]) => string }} pathModule injectable `path`
 */
function getWindowStatePath(userDataPath, pathModule) {
  return pathModule.join(userDataPath, WINDOW_STATE_FILENAME);
}

/**
 * Normalize unknown persisted input into a valid window state object.
 * Invalid/missing fields fall back to defaults; never throws.
 * @param {unknown} raw
 * @param {{ width?: number, height?: number, minWidth?: number, minHeight?: number }} [defaults]
 * @returns {{ width: number, height: number, x?: number, y?: number, isMaximized: boolean }}
 */
function normalizeWindowState(raw, defaults = {}) {
  const { defaultWidth, defaultHeight, minWidth, minHeight } = resolveDefaults(defaults);
  const source = raw && typeof raw === 'object' ? raw : {};
  const boundsSource =
    !isFiniteNumber(source.width) &&
    !isFiniteNumber(source.height) &&
    source.normalBounds &&
    typeof source.normalBounds === 'object'
      ? source.normalBounds
      : source;

  const width =
    isFiniteNumber(boundsSource.width) && Math.round(boundsSource.width) >= minWidth
      ? Math.round(boundsSource.width)
      : defaultWidth;
  const height =
    isFiniteNumber(boundsSource.height) && Math.round(boundsSource.height) >= minHeight
      ? Math.round(boundsSource.height)
      : defaultHeight;

  const result = {
    width,
    height,
    isMaximized: typeof source.isMaximized === 'boolean' ? source.isMaximized : false,
  };

  if (isFiniteNumber(boundsSource.x) && isFiniteNumber(boundsSource.y)) {
    result.x = Math.round(boundsSource.x);
    result.y = Math.round(boundsSource.y);
  }

  return result;
}

/**
 * Load persisted window state from disk. Missing or corrupt files yield defaults (never throws).
 * @param {{ fs: any, pathModule: any, userDataPath: string, defaults?: object }} options
 */
function loadWindowState({ fs, pathModule, userDataPath, defaults }) {
  try {
    const statePath = getWindowStatePath(userDataPath, pathModule);
    if (!fs.existsSync(statePath)) return normalizeWindowState({}, defaults);
    const raw = JSON.parse(fs.readFileSync(statePath, 'utf-8'));
    return normalizeWindowState(raw, defaults);
  } catch {
    return normalizeWindowState({}, defaults);
  }
}

/**
 * Persist normalized window state to disk (atomic tmp+rename when supported).
 * @param {{ fs: any, pathModule: any, userDataPath: string, defaults?: object }} options
 * @param {unknown} state
 */
function saveWindowState({ fs, pathModule, userDataPath, defaults }, state) {
  const normalized = normalizeWindowState(state, defaults);
  const statePath = getWindowStatePath(userDataPath, pathModule);
  const serialized = JSON.stringify(normalized, null, 2);

  if (typeof fs.mkdirSync === 'function' && typeof pathModule.dirname === 'function') {
    fs.mkdirSync(pathModule.dirname(statePath), { recursive: true });
  }

  if (typeof fs.renameSync === 'function') {
    const tmpPath = `${statePath}.tmp`;
    fs.writeFileSync(tmpPath, serialized, 'utf-8');
    fs.renameSync(tmpPath, statePath);
  } else {
    fs.writeFileSync(statePath, serialized, 'utf-8');
  }

  return normalized;
}

/**
 * Extract a validated workArea rectangle from an Electron Display object.
 * @param {unknown} display
 * @returns {{ x: number, y: number, width: number, height: number } | null}
 */
function getDisplayWorkArea(display) {
  if (!display || typeof display !== 'object') return null;
  const candidate =
    display.workArea && typeof display.workArea === 'object'
      ? display.workArea
      : display.bounds && typeof display.bounds === 'object'
        ? display.bounds
        : null;
  if (!candidate) return null;
  if (
    !isFiniteNumber(candidate.x) ||
    !isFiniteNumber(candidate.y) ||
    !isFiniteNumber(candidate.width) ||
    !isFiniteNumber(candidate.height) ||
    candidate.width <= 0 ||
    candidate.height <= 0
  ) {
    return null;
  }
  return {
    x: Math.round(candidate.x),
    y: Math.round(candidate.y),
    width: Math.round(candidate.width),
    height: Math.round(candidate.height),
  };
}

/**
 * Compute intersection dimensions and area between two rectangles.
 */
function computeIntersection(rectA, rectB) {
  const left = Math.max(rectA.x, rectB.x);
  const top = Math.max(rectA.y, rectB.y);
  const right = Math.min(rectA.x + rectA.width, rectB.x + rectB.width);
  const bottom = Math.min(rectA.y + rectA.height, rectB.y + rectB.height);
  const width = Math.max(0, right - left);
  const height = Math.max(0, bottom - top);
  return { width, height, area: width * height };
}

/**
 * Clamp a window rectangle so it fits completely inside a display workArea.
 */
function clampBoundsToWorkArea(bounds, workArea, { minWidth, minHeight }) {
  const effectiveMinWidth = Math.min(minWidth, workArea.width);
  const effectiveMinHeight = Math.min(minHeight, workArea.height);
  const width = Math.max(effectiveMinWidth, Math.min(Math.round(bounds.width), workArea.width));
  const height = Math.max(effectiveMinHeight, Math.min(Math.round(bounds.height), workArea.height));
  const maxX = workArea.x + workArea.width - width;
  const maxY = workArea.y + workArea.height - height;
  const x = Math.max(workArea.x, Math.min(Math.round(bounds.x), maxX));
  const y = Math.max(workArea.y, Math.min(Math.round(bounds.y), maxY));
  return { x, y, width, height };
}

/**
 * Center a window of the requested size inside a display workArea, clamping if oversized.
 */
function centerBoundsInWorkArea(size, workArea, { minWidth, minHeight }) {
  const effectiveMinWidth = Math.min(minWidth, workArea.width);
  const effectiveMinHeight = Math.min(minHeight, workArea.height);
  const width = Math.max(effectiveMinWidth, Math.min(Math.round(size.width), workArea.width));
  const height = Math.max(effectiveMinHeight, Math.min(Math.round(size.height), workArea.height));
  const x = Math.round(workArea.x + (workArea.width - width) / 2);
  const y = Math.round(workArea.y + (workArea.height - height) / 2);
  return { x, y, width, height };
}

/**
 * Resolve persisted window state against currently connected displays.
 *
 * - If the saved rectangle has sufficient overlap with at least one display's
 *   `workArea`, clamp it into the best-matching display's `workArea`.
 * - If the saved rectangle is off-screen (e.g. external monitor unplugged) or
 *   has no saved position, fall back safely to the primary display's `workArea`
 *   (centered default size when off-screen, centered clamped size when no x/y).
 * - If no display info is available, return normalized dimensions without x/y.
 *
 * @param {unknown} savedState
 * @param {{ displays?: unknown[], primaryDisplay?: unknown, defaults?: object }} [options]
 * @returns {{ width: number, height: number, x?: number, y?: number, isMaximized: boolean }}
 */
function resolveInitialWindowState(savedState, options = {}) {
  const { defaultWidth, defaultHeight, minWidth, minHeight } = resolveDefaults(options.defaults);
  const normalized = normalizeWindowState(savedState, options.defaults);

  const validAreas = Array.isArray(options.displays)
    ? options.displays.map(getDisplayWorkArea).filter(Boolean)
    : [];
  const primaryWorkArea = getDisplayWorkArea(options.primaryDisplay) || validAreas[0] || null;

  const hasSavedPosition = isFiniteNumber(normalized.x) && isFiniteNumber(normalized.y);

  if (hasSavedPosition && validAreas.length > 0) {
    let bestArea = null;
    let bestOverlapArea = 0;

    for (const area of validAreas) {
      const overlap = computeIntersection(normalized, area);
      const requiredWidth = Math.min(MIN_VISIBLE_WIDTH, normalized.width, area.width);
      const requiredHeight = Math.min(MIN_VISIBLE_HEIGHT, normalized.height, area.height);
      if (
        overlap.width >= requiredWidth &&
        overlap.height >= requiredHeight &&
        overlap.area > bestOverlapArea
      ) {
        bestOverlapArea = overlap.area;
        bestArea = area;
      }
    }

    if (bestArea) {
      const clamped = clampBoundsToWorkArea(normalized, bestArea, { minWidth, minHeight });
      return {
        ...clamped,
        isMaximized: normalized.isMaximized,
      };
    }

    // Saved position is completely off-screen (e.g. external display disconnected):
    // safely fall back to centered default dimensions on the primary display.
    if (primaryWorkArea) {
      const centered = centerBoundsInWorkArea(
        { width: defaultWidth, height: defaultHeight },
        primaryWorkArea,
        { minWidth, minHeight },
      );
      return {
        ...centered,
        isMaximized: normalized.isMaximized,
      };
    }

    return {
      width: defaultWidth,
      height: defaultHeight,
      isMaximized: normalized.isMaximized,
    };
  }

  if (primaryWorkArea) {
    const centered = centerBoundsInWorkArea(
      { width: normalized.width, height: normalized.height },
      primaryWorkArea,
      { minWidth, minHeight },
    );
    return {
      ...centered,
      isMaximized: normalized.isMaximized,
    };
  }

  return {
    width: normalized.width,
    height: normalized.height,
    isMaximized: normalized.isMaximized,
  };
}

/**
 * Track a BrowserWindow's normal bounds and maximized state with debounced persistence.
 * Never overwrites `normalBounds` while the window is maximized, minimized, full-screen,
 * or hidden in tray.
 *
 * @param {{
 *   win: any,
 *   initialState?: unknown,
 *   onSave: (state: { width: number, height: number, x?: number, y?: number, isMaximized: boolean }) => void,
 *   debounceMs?: number,
 *   defaults?: object,
 *   schedule?: typeof setTimeout,
 *   cancel?: typeof clearTimeout,
 * }} options
 */
function createWindowStateTracker({
  win,
  initialState,
  onSave,
  debounceMs = DEFAULT_SAVE_DEBOUNCE_MS,
  defaults = {},
  schedule = setTimeout,
  cancel = clearTimeout,
}) {
  const { minWidth, minHeight } = resolveDefaults(defaults);
  const initial = normalizeWindowState(initialState, defaults);

  let normalBounds = {
    width: initial.width,
    height: initial.height,
    ...(isFiniteNumber(initial.x) && isFiniteNumber(initial.y)
      ? { x: initial.x, y: initial.y }
      : {}),
  };
  let isMaximized = initial.isMaximized;
  let saveTimer = null;
  let disposed = false;

  const getState = () => ({
    ...normalBounds,
    isMaximized,
  });

  const isWindowDestroyed = () =>
    !win || (typeof win.isDestroyed === 'function' && win.isDestroyed());

  const captureCurrentState = ({ allowUpdateMaximized = true } = {}) => {
    if (disposed || isWindowDestroyed()) return false;
    const visible = typeof win.isVisible === 'function' ? win.isVisible() : true;
    const minimized = typeof win.isMinimized === 'function' ? win.isMinimized() : false;
    const fullScreen = typeof win.isFullScreen === 'function' ? win.isFullScreen() : false;
    const maximized = typeof win.isMaximized === 'function' ? win.isMaximized() : false;

    if (!visible || minimized || fullScreen) {
      return false;
    }

    if (maximized) {
      if (allowUpdateMaximized) {
        isMaximized = true;
      }
      return false;
    }

    if (allowUpdateMaximized) {
      isMaximized = false;
    }

    const bounds = typeof win.getBounds === 'function' ? win.getBounds() : null;
    if (
      bounds &&
      isFiniteNumber(bounds.x) &&
      isFiniteNumber(bounds.y) &&
      isFiniteNumber(bounds.width) &&
      isFiniteNumber(bounds.height) &&
      Math.round(bounds.width) >= minWidth &&
      Math.round(bounds.height) >= minHeight
    ) {
      normalBounds = {
        x: Math.round(bounds.x),
        y: Math.round(bounds.y),
        width: Math.round(bounds.width),
        height: Math.round(bounds.height),
      };
      return true;
    }
    return false;
  };

  const persistNow = () => {
    if (typeof onSave !== 'function') return;
    try {
      onSave(getState());
    } catch {
      /* persistence failure must never crash the main window */
    }
  };

  const cancelPendingSave = () => {
    if (saveTimer !== null) {
      cancel(saveTimer);
      saveTimer = null;
    }
  };

  const scheduleSave = () => {
    if (disposed) return;
    cancelPendingSave();
    saveTimer = schedule(() => {
      saveTimer = null;
      if (!disposed) {
        persistNow();
      }
    }, debounceMs);
  };

  const handleResizeOrMove = () => {
    if (captureCurrentState({ allowUpdateMaximized: false })) {
      scheduleSave();
    }
  };

  const handleMaximize = () => {
    if (disposed || isWindowDestroyed()) return;
    isMaximized = true;
    scheduleSave();
  };

  const handleUnmaximize = () => {
    if (disposed || isWindowDestroyed()) return;
    isMaximized = false;
    captureCurrentState({ allowUpdateMaximized: false });
    scheduleSave();
  };

  if (win && typeof win.on === 'function') {
    win.on('resize', handleResizeOrMove);
    win.on('move', handleResizeOrMove);
    win.on('maximize', handleMaximize);
    win.on('unmaximize', handleUnmaximize);
  }

  const flush = () => {
    cancelPendingSave();
    if (!disposed) {
      captureCurrentState({ allowUpdateMaximized: true });
    }
    persistNow();
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    cancelPendingSave();
    if (win && typeof win.removeListener === 'function') {
      win.removeListener('resize', handleResizeOrMove);
      win.removeListener('move', handleResizeOrMove);
      win.removeListener('maximize', handleMaximize);
      win.removeListener('unmaximize', handleUnmaximize);
    }
  };

  return {
    getState,
    flush,
    dispose,
  };
}

module.exports = {
  WINDOW_STATE_FILENAME,
  DEFAULT_WINDOW_WIDTH,
  DEFAULT_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  MIN_WINDOW_HEIGHT,
  MIN_VISIBLE_WIDTH,
  MIN_VISIBLE_HEIGHT,
  DEFAULT_SAVE_DEBOUNCE_MS,
  DEFAULT_WINDOW_STATE,
  getWindowStatePath,
  normalizeWindowState,
  loadWindowState,
  saveWindowState,
  getDisplayWorkArea,
  computeIntersection,
  clampBoundsToWorkArea,
  centerBoundsInWorkArea,
  resolveInitialWindowState,
  createWindowStateTracker,
};

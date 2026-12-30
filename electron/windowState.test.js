const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const {
  WINDOW_STATE_FILENAME,
  DEFAULT_WINDOW_WIDTH,
  DEFAULT_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  MIN_WINDOW_HEIGHT,
  DEFAULT_WINDOW_STATE,
  getWindowStatePath,
  normalizeWindowState,
  loadWindowState,
  saveWindowState,
  resolveInitialWindowState,
  createWindowStateTracker,
} = require('./windowState');

function makeDisplay(x, y, width, height) {
  return {
    workArea: { x, y, width, height },
    bounds: { x, y, width, height },
  };
}

function makeMockWindow(initialBounds = { x: 100, y: 120, width: 1280, height: 820 }) {
  const emitter = new EventEmitter();
  let bounds = { ...initialBounds };
  let maximized = false;
  let minimized = false;
  let fullScreen = false;
  let visible = true;
  let destroyed = false;

  const win = Object.assign(emitter, {
    getBounds: () => ({ ...bounds }),
    isMaximized: () => maximized,
    isMinimized: () => minimized,
    isFullScreen: () => fullScreen,
    isVisible: () => visible,
    isDestroyed: () => destroyed,
    setMockState(next) {
      if (next.bounds) bounds = { ...next.bounds };
      if (typeof next.maximized === 'boolean') maximized = next.maximized;
      if (typeof next.minimized === 'boolean') minimized = next.minimized;
      if (typeof next.fullScreen === 'boolean') fullScreen = next.fullScreen;
      if (typeof next.visible === 'boolean') visible = next.visible;
      if (typeof next.destroyed === 'boolean') destroyed = next.destroyed;
    },
  });

  return win;
}

describe('windowState defaults & normalization (#978)', () => {
  it('exposes expected default dimensions and maximized=false', () => {
    assert.equal(WINDOW_STATE_FILENAME, 'window-state.json');
    assert.equal(DEFAULT_WINDOW_STATE.width, DEFAULT_WINDOW_WIDTH);
    assert.equal(DEFAULT_WINDOW_STATE.height, DEFAULT_WINDOW_HEIGHT);
    assert.equal(DEFAULT_WINDOW_STATE.isMaximized, false);
    assert.equal('x' in DEFAULT_WINDOW_STATE, false);
    assert.equal('y' in DEFAULT_WINDOW_STATE, false);
  });

  it('normalizes invalid, partial, and sub-minimum values safely', () => {
    assert.deepEqual(normalizeWindowState(null), { ...DEFAULT_WINDOW_STATE });
    assert.deepEqual(normalizeWindowState(undefined), { ...DEFAULT_WINDOW_STATE });
    assert.deepEqual(normalizeWindowState('corrupt'), { ...DEFAULT_WINDOW_STATE });

    assert.deepEqual(
      normalizeWindowState({
        width: 400,
        height: 200,
        x: '100',
        y: NaN,
        isMaximized: 'yes',
      }),
      {
        width: DEFAULT_WINDOW_WIDTH,
        height: DEFAULT_WINDOW_HEIGHT,
        isMaximized: false,
      },
    );

    assert.deepEqual(
      normalizeWindowState({
        width: 1440.4,
        height: 900.6,
        x: 120.2,
        y: 80.7,
        isMaximized: true,
      }),
      {
        width: 1440,
        height: 901,
        x: 120,
        y: 81,
        isMaximized: true,
      },
    );

    // Omitting one coordinate drops both x and y so half-positions are never restored.
    assert.deepEqual(normalizeWindowState({ width: 1300, height: 850, x: 100 }), {
      width: 1300,
      height: 850,
      isMaximized: false,
    });
  });

  it('supports legacy/nested normalBounds shape when top-level width/height are absent', () => {
    assert.deepEqual(
      normalizeWindowState({
        normalBounds: { x: 220, y: 140, width: 1360, height: 840 },
        isMaximized: true,
      }),
      {
        x: 220,
        y: 140,
        width: 1360,
        height: 840,
        isMaximized: true,
      },
    );
  });

  it('builds window-state.json path inside userData', () => {
    assert.equal(
      getWindowStatePath('/tmp/gsm-user-data', path),
      path.join('/tmp/gsm-user-data', 'window-state.json'),
    );
  });
});

describe('windowState disk persistence', () => {
  it('saves and loads window state cleanly on disk', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-window-state-'));
    try {
      const saved = saveWindowState(
        { fs, pathModule: path, userDataPath: tmpDir },
        { x: 180, y: 95, width: 1420, height: 880, isMaximized: true },
      );
      assert.deepEqual(saved, {
        x: 180,
        y: 95,
        width: 1420,
        height: 880,
        isMaximized: true,
      });

      const loaded = loadWindowState({ fs, pathModule: path, userDataPath: tmpDir });
      assert.deepEqual(loaded, saved);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('falls back to defaults when state file is missing or contains corrupt JSON', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-window-state-corrupt-'));
    try {
      assert.deepEqual(loadWindowState({ fs, pathModule: path, userDataPath: tmpDir }), {
        ...DEFAULT_WINDOW_STATE,
      });

      const statePath = getWindowStatePath(tmpDir, path);
      fs.writeFileSync(statePath, '{not valid json!!!', 'utf-8');
      assert.deepEqual(loadWindowState({ fs, pathModule: path, userDataPath: tmpDir }), {
        ...DEFAULT_WINDOW_STATE,
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('resolveInitialWindowState multi-display visibility validation', () => {
  const primary = makeDisplay(0, 0, 1920, 1040);
  const secondaryRight = makeDisplay(1920, 0, 2560, 1400);
  const secondaryLeft = makeDisplay(-1920, 0, 1920, 1040);

  it('restores exact bounds when window is fully inside a visible display workArea', () => {
    const resolved = resolveInitialWindowState(
      { x: 2100, y: 120, width: 1400, height: 900, isMaximized: false },
      { displays: [primary, secondaryRight], primaryDisplay: primary },
    );
    assert.deepEqual(resolved, {
      x: 2100,
      y: 120,
      width: 1400,
      height: 900,
      isMaximized: false,
    });
  });

  it('supports negative coordinates on a left-side secondary monitor', () => {
    const resolved = resolveInitialWindowState(
      { x: -1600, y: 100, width: 1280, height: 800, isMaximized: false },
      { displays: [primary, secondaryLeft], primaryDisplay: primary },
    );
    assert.deepEqual(resolved, {
      x: -1600,
      y: 100,
      width: 1280,
      height: 800,
      isMaximized: false,
    });
  });

  it('falls back safely to centered default dimensions on primary display when external monitor is unplugged', () => {
    const resolved = resolveInitialWindowState(
      { x: 2200, y: 150, width: 1600, height: 1000, isMaximized: false },
      { displays: [primary], primaryDisplay: primary },
    );
    assert.deepEqual(resolved, {
      x: 360,
      y: 120,
      width: DEFAULT_WINDOW_WIDTH,
      height: DEFAULT_WINDOW_HEIGHT,
      isMaximized: false,
    });
  });

  it('falls back safely when saved window has insufficient overlap (barely peeking off-screen)', () => {
    // Only 30px of width overlaps primary display — not enough to grab/use safely.
    const resolved = resolveInitialWindowState(
      { x: 1890, y: 100, width: 1200, height: 800, isMaximized: false },
      { displays: [primary], primaryDisplay: primary },
    );
    assert.deepEqual(resolved, {
      x: 360,
      y: 120,
      width: DEFAULT_WINDOW_WIDTH,
      height: DEFAULT_WINDOW_HEIGHT,
      isMaximized: false,
    });
  });

  it('clamps oversized saved dimensions and negative titlebar y into the matched display workArea', () => {
    const smallLaptop = makeDisplay(0, 40, 1366, 728);
    const resolved = resolveInitialWindowState(
      { x: -50, y: 10, width: 1800, height: 1100, isMaximized: false },
      { displays: [smallLaptop], primaryDisplay: smallLaptop },
    );
    assert.deepEqual(resolved, {
      x: 0,
      y: 40,
      width: 1366,
      height: 728,
      isMaximized: false,
    });
  });

  it('preserves isMaximized flag even when off-screen normalBounds fall back to centered defaults', () => {
    const resolved = resolveInitialWindowState(
      { x: 3000, y: 200, width: 1400, height: 900, isMaximized: true },
      { displays: [primary], primaryDisplay: primary },
    );
    assert.deepEqual(resolved, {
      x: 360,
      y: 120,
      width: DEFAULT_WINDOW_WIDTH,
      height: DEFAULT_WINDOW_HEIGHT,
      isMaximized: true,
    });
  });

  it('centers saved size on primary display when no x/y were persisted', () => {
    const resolved = resolveInitialWindowState(
      { width: 1400, height: 900, isMaximized: false },
      { displays: [primary], primaryDisplay: primary },
    );
    assert.deepEqual(resolved, {
      x: 260,
      y: 70,
      width: 1400,
      height: 900,
      isMaximized: false,
    });
  });

  it('returns normalized dimensions without x/y when display list is empty', () => {
    const resolved = resolveInitialWindowState(
      { x: 100, y: 100, width: 1300, height: 850, isMaximized: true },
      { displays: [] },
    );
    assert.deepEqual(resolved, {
      width: 1300,
      height: 850,
      isMaximized: true,
    });
  });
});

describe('createWindowStateTracker debouncing & normalBounds preservation', () => {
  it('debounces resize/move saves and flushes immediately on close', () => {
    const win = makeMockWindow({ x: 100, y: 100, width: 1200, height: 800 });
    const savedStates = [];
    const scheduled = new Map();
    let nextTimerId = 1;

    const tracker = createWindowStateTracker({
      win,
      initialState: { x: 100, y: 100, width: 1200, height: 800, isMaximized: false },
      onSave: (state) => savedStates.push(state),
      debounceMs: 300,
      schedule: (fn) => {
        const id = nextTimerId++;
        scheduled.set(id, fn);
        return id;
      },
      cancel: (id) => {
        scheduled.delete(id);
      },
    });

    win.setMockState({ bounds: { x: 150, y: 140, width: 1250, height: 820 } });
    win.emit('move');
    win.setMockState({ bounds: { x: 160, y: 150, width: 1320, height: 860 } });
    win.emit('resize');

    // Only one debounced timer should remain active, and nothing persisted yet.
    assert.equal(scheduled.size, 1);
    assert.equal(savedStates.length, 0);

    // Fire debounced timer.
    for (const fn of [...scheduled.values()]) fn();
    scheduled.clear();

    assert.deepEqual(savedStates, [
      { x: 160, y: 150, width: 1320, height: 860, isMaximized: false },
    ]);

    // Update bounds again and flush immediately without waiting for debounce.
    win.setMockState({ bounds: { x: 200, y: 180, width: 1400, height: 900 } });
    win.emit('resize');
    tracker.flush();

    assert.equal(scheduled.size, 0);
    assert.deepEqual(savedStates.at(-1), {
      x: 200,
      y: 180,
      width: 1400,
      height: 900,
      isMaximized: false,
    });

    tracker.dispose();
  });

  it('preserves normalBounds when window is maximized, minimized, full-screen, or hidden to tray', () => {
    const win = makeMockWindow({ x: 240, y: 160, width: 1280, height: 840 });
    const savedStates = [];

    const tracker = createWindowStateTracker({
      win,
      initialState: { x: 240, y: 160, width: 1280, height: 840, isMaximized: false },
      onSave: (state) => savedStates.push(state),
      schedule: (fn) => {
        fn();
        return 1;
      },
      cancel: () => {},
    });

    // Maximize window: bounds expand to full monitor, but normalBounds must NOT be overwritten.
    win.setMockState({
      maximized: true,
      bounds: { x: 0, y: 0, width: 1920, height: 1040 },
    });
    win.emit('resize');
    win.emit('maximize');

    assert.deepEqual(tracker.getState(), {
      x: 240,
      y: 160,
      width: 1280,
      height: 840,
      isMaximized: true,
    });

    // Minimize / hide to tray while maximized: must preserve both normalBounds and isMaximized=true.
    win.setMockState({
      minimized: true,
      visible: false,
      bounds: { x: -32000, y: -32000, width: 160, height: 28 },
    });
    win.emit('move');
    win.emit('resize');
    tracker.flush();

    assert.deepEqual(savedStates.at(-1), {
      x: 240,
      y: 160,
      width: 1280,
      height: 840,
      isMaximized: true,
    });

    // Enter full-screen: must also not overwrite normalBounds.
    win.setMockState({
      minimized: false,
      visible: true,
      maximized: false,
      fullScreen: true,
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    });
    win.emit('resize');
    tracker.flush();
    assert.deepEqual(savedStates.at(-1), {
      x: 240,
      y: 160,
      width: 1280,
      height: 840,
      isMaximized: true,
    });

    // Unmaximize back to a new normal size: now normalBounds updates and isMaximized=false.
    win.setMockState({
      fullScreen: false,
      maximized: false,
      bounds: { x: 300, y: 200, width: 1350, height: 880 },
    });
    win.emit('unmaximize');

    assert.deepEqual(savedStates.at(-1), {
      x: 300,
      y: 200,
      width: 1350,
      height: 880,
      isMaximized: false,
    });

    tracker.dispose();
  });

  it('ignores sub-minimum transient bounds and stops saving after dispose', () => {
    const win = makeMockWindow({ x: 100, y: 100, width: 1200, height: 800 });
    const savedStates = [];

    const tracker = createWindowStateTracker({
      win,
      initialState: { x: 100, y: 100, width: 1200, height: 800, isMaximized: false },
      onSave: (state) => savedStates.push(state),
      schedule: (fn) => {
        fn();
        return 1;
      },
      cancel: () => {},
    });

    win.setMockState({
      bounds: { x: 100, y: 100, width: MIN_WINDOW_WIDTH - 100, height: MIN_WINDOW_HEIGHT - 100 },
    });
    win.emit('resize');
    assert.equal(savedStates.length, 0);

    tracker.dispose();
    win.setMockState({ bounds: { x: 300, y: 300, width: 1400, height: 900 } });
    win.emit('resize');
    assert.equal(savedStates.length, 0);
  });
});

describe('electron/main.js windowState wiring', () => {
  it('wires loadWindowState, resolveInitialWindowState, createWindowStateTracker, and maximize restore in main.js', () => {
    const source = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
    assert.match(source, /require\('\.\/windowState'\)/);
    assert.match(source, /loadWindowState\(/);
    assert.match(source, /resolveInitialWindowState\(/);
    assert.match(source, /screen\.getAllDisplays\(\)/);
    assert.match(source, /createWindowStateTracker\(/);
    assert.match(source, /windowStateTracker\?\.flush\(\)/);
    assert.match(source, /windowStateTracker\?\.dispose\(\)/);
    assert.match(source, /mainWindow\.maximize\(\)/);
  });
});

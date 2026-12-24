const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const {
  scheduleMinimizeToTray,
  hideWindowToTray,
  restoreWindowFromTray,
  registerDidFinishLoadPaintProbe,
  probeWindowPaint,
  isPaintProbePlatform,
} = require('./windowLifecycle');

function withPlatform(platform, run) {
  const original = process.platform;
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  try {
    run();
  } finally {
    Object.defineProperty(process, 'platform', { value: original, configurable: true });
  }
}

function makeWindow({ minimized = true, destroyed = false, visible = false } = {}) {
  return {
    hidden: false,
    minimized,
    destroyed,
    visible,
    focused: false,
    calls: [],
    restore() {
      this.calls.push('restore');
      this.minimized = false;
    },
    hide() {
      this.calls.push('hide');
      this.hidden = true;
    },
    show() {
      this.calls.push('show');
      this.visible = true;
    },
    focus() {
      this.calls.push('focus');
      this.focused = true;
    },
    isDestroyed() {
      return this.destroyed;
    },
    isMinimized() {
      return this.minimized;
    },
    isVisible() {
      return this.visible;
    },
    isFocused() {
      return this.focused;
    },
  };
}

describe('scheduleMinimizeToTray', () => {
  it('defers hide until after the native minimize dispatch', () => {
    const win = makeWindow();
    let deferred;

    scheduleMinimizeToTray({
      win,
      shouldHide: () => true,
      schedule: (callback) => {
        deferred = callback;
      },
    });

    assert.equal(win.hidden, false);
    deferred();
    assert.equal(win.hidden, true);
  });

  it('does not schedule when minimize-to-tray is disabled', () => {
    const win = makeWindow();
    let scheduled = false;

    scheduleMinimizeToTray({
      win,
      shouldHide: () => false,
      schedule: () => {
        scheduled = true;
      },
    });

    assert.equal(scheduled, false);
    assert.equal(win.hidden, false);
  });

  it('skips a stale hide if the window was restored first', () => {
    const win = makeWindow();
    let deferred;

    scheduleMinimizeToTray({
      win,
      shouldHide: () => true,
      schedule: (callback) => {
        deferred = callback;
      },
    });
    win.minimized = false;
    deferred();

    assert.equal(win.hidden, false);
  });

  it('rechecks the preference and destroyed state at fire time', () => {
    let enabled = true;
    const win = makeWindow();
    const callbacks = [];

    scheduleMinimizeToTray({
      win,
      shouldHide: () => enabled,
      schedule: (callback) => callbacks.push(callback),
    });
    enabled = false;
    callbacks[0]();
    assert.equal(win.hidden, false);

    enabled = true;
    scheduleMinimizeToTray({
      win,
      shouldHide: () => enabled,
      schedule: (callback) => callbacks.push(callback),
    });
    win.destroyed = true;
    callbacks[1]();
    assert.equal(win.hidden, false);
  });

  it('clears the iconic state before hiding on Windows', () => {
    const win = makeWindow();

    withPlatform('win32', () => {
      scheduleMinimizeToTray({
        win,
        shouldHide: () => true,
        schedule: (callback) => callback(),
      });
    });

    // A window hidden while iconic parks its compositor and defeats the later
    // tray-show restore (#551); the parked window must only ever be hidden.
    assert.deepEqual(win.calls, ['restore', 'hide']);
    assert.equal(win.minimized, false);
    assert.equal(win.hidden, true);
  });

  it('hides directly without restoring outside Windows', () => {
    const win = makeWindow();

    withPlatform('darwin', () => {
      scheduleMinimizeToTray({
        win,
        shouldHide: () => true,
        schedule: (callback) => callback(),
      });
    });

    assert.deepEqual(win.calls, ['hide']);
    assert.equal(win.hidden, true);
  });
});

describe('hideWindowToTray', () => {
  it('clears the iconic state before hiding on Windows', () => {
    const win = makeWindow({ minimized: true });

    withPlatform('win32', () => hideWindowToTray({ win }));

    assert.deepEqual(win.calls, ['restore', 'hide']);
    assert.equal(win.minimized, false);
    assert.equal(win.hidden, true);
  });

  it('hides an already normal window on Windows without restoring', () => {
    const win = makeWindow({ minimized: false });

    withPlatform('win32', () => hideWindowToTray({ win }));

    assert.deepEqual(win.calls, ['hide']);
    assert.equal(win.hidden, true);
  });

  it('hides directly outside Windows', () => {
    const win = makeWindow({ minimized: true });

    withPlatform('darwin', () => hideWindowToTray({ win }));

    assert.deepEqual(win.calls, ['hide']);
    assert.equal(win.hidden, true);
  });
});

describe('restoreWindowFromTray', () => {
  it('restores, then always re-runs show and focus', () => {
    const win = makeWindow({ minimized: true });

    restoreWindowFromTray({ win });

    assert.deepEqual(win.calls, ['restore', 'show', 'focus']);
    assert.equal(win.minimized, false);
    assert.equal(win.visible, true);
  });

  it('shows a hidden non-minimized window without restoring', () => {
    const win = makeWindow({ minimized: false, visible: false });

    restoreWindowFromTray({ win });

    assert.deepEqual(win.calls, ['show', 'focus']);
    assert.equal(win.visible, true);
  });

  it('re-runs show even when the window already reports itself visible', () => {
    // Regression: a window hidden while iconic can be surfaced by restore()'s
    // SC_RESTORE without the content show path, so it reports visible while its
    // compositor stays parked and clicks never land (#551). Only an
    // unconditional show() repairs that state.
    const win = makeWindow({ minimized: false, visible: true });

    restoreWindowFromTray({ win });

    assert.deepEqual(win.calls, ['show', 'focus']);
  });
});

describe('isPaintProbePlatform', () => {
  it('enables the paint probe only on Windows', () => {
    // The probe + hide/show wake cycle recover the Windows parked-compositor
    // state (#533/#551); Windows is the only platform that parks a compositor.
    // On macOS Chromium legitimately stalls rAF for occluded windows, so the
    // ungated probe timed out on window activation and its wake cycle ate
    // clicks for seconds.
    assert.equal(isPaintProbePlatform('win32'), true);
    assert.equal(isPaintProbePlatform('darwin'), false);
    assert.equal(isPaintProbePlatform('linux'), false);
  });

  it('gates paint-probe scheduling in the main process on the platform check', () => {
    const source = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
    const fnStart = source.indexOf('function scheduleWindowPaintProbe(reason) {');
    assert.ok(fnStart >= 0, 'scheduleWindowPaintProbe must be defined');
    const fnBody = source.slice(fnStart, source.indexOf('\n}\n', fnStart));
    assert.match(fnBody, /if \(!isPaintProbePlatform\(\)\) return;/);
    assert.ok(
      fnBody.indexOf('isPaintProbePlatform()') < fnBody.indexOf('setTimeout('),
      'the platform gate must run before the probe timer is armed',
    );
  });
});

describe('registerDidFinishLoadPaintProbe', () => {
  it('schedules a probe after did-finish-load when the window is visible', () => {
    const webContents = new EventEmitter();
    let visible = false;
    const reasons = [];

    registerDidFinishLoadPaintProbe({
      webContents,
      getWindow: () => ({ isVisible: () => visible }),
      scheduleProbe: (reason) => reasons.push(reason),
    });

    webContents.emit('did-finish-load');
    assert.deepEqual(reasons, []);

    visible = true;
    webContents.emit('did-finish-load');
    assert.deepEqual(reasons, ['did-finish-load']);
  });

  it('is wired into the Electron main process', () => {
    const source = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
    assert.match(source, /registerDidFinishLoadPaintProbe\(\{/);
  });

  it('routes tray restore through restoreWindowFromTray', () => {
    const source = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
    const fnStart = source.indexOf('function restoreMainWindow() {');
    assert.ok(fnStart >= 0, 'restoreMainWindow must be defined');
    // Scope the assertions to the function body so a stray mention elsewhere
    // in main.js cannot satisfy the wiring check.
    const fnBody = source.slice(fnStart, source.indexOf('\n}\n', fnStart));
    // Pin the whole guard block so the test verifies the recreate-on-destroyed
    // branch and that the restore call stays unconditional at top level:
    // wrapping it in a conditional would leave a hidden window unpainted,
    // because probeWindowPaint returns early for invisible windows.
    const restoreAt = fnBody.search(
      /^ {2}if \(!mainWindow \|\| mainWindow\.isDestroyed\(\)\) \{\n {4}createWindow\(\);\n {4}return;\n {2}\}\n {2}restoreWindowFromTray\(\{ win: mainWindow \}\);$/m,
    );
    const probeAt = fnBody.indexOf("scheduleWindowPaintProbe('restore-main-window')");
    assert.ok(restoreAt > 0, 'restoreMainWindow must call restoreWindowFromTray');
    assert.ok(probeAt > restoreAt, 'the paint probe must be armed after the restore');
  });

  it('disables native window occlusion before the app is ready', () => {
    const source = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
    const readyAt = source.indexOf('app.whenReady(');
    const switchAt = source.search(
      /^\s*app\.commandLine\.appendSwitch\('disable-features', 'CalculateNativeWinOcclusion'\)/m,
    );
    assert.ok(switchAt > 0 && switchAt < readyAt);
    assert.match(
      source,
      /^if \(process\.platform === 'win32'\) \{\n\s*app\.commandLine\.appendSwitch\('disable-features', 'CalculateNativeWinOcclusion'\)/m,
    );
  });
});

function makeProbeWindow({
  focused = true,
  visible = true,
  minimized = false,
  loading = false,
  reloadError = null,
} = {}) {
  const timers = new Map();
  const scheduleDelays = [];
  let scheduledTimerCount = 0;
  const records = [];
  const scripts = [];
  let reloads = 0;
  let invalidations = 0;
  let wakeError = null;
  const wakeSteps = [];
  let resolveFrame;
  let rejectFrame;
  let focusedState = focused;
  let visibleState = visible;
  let minimizedState = minimized;
  let loadingState = loading;
  let cpuPercent = null;
  let invalidateError = null;
  const win = {
    webContents: {
      executeJavaScript(script) {
        scripts.push(script);
        return new Promise((resolve, reject) => {
          resolveFrame = resolve;
          rejectFrame = reject;
        });
      },
      invalidate() {
        if (invalidateError) throw invalidateError;
        invalidations += 1;
      },
      isLoadingMainFrame() {
        return loadingState;
      },
      isDestroyed() {
        return false;
      },
      reload() {
        if (reloadError) throw reloadError;
        reloads += 1;
      },
    },
    isDestroyed: () => false,
    isVisible: () => visibleState,
    isMinimized: () => minimizedState,
    isFocused: () => focusedState,
    restore() {
      if (wakeError) throw wakeError;
      wakeSteps.push('restore');
      minimizedState = false;
    },
    hide() {
      if (wakeError) throw wakeError;
      wakeSteps.push('hide');
    },
    show() {
      if (wakeError) throw wakeError;
      wakeSteps.push('show');
    },
    focus() {
      if (wakeError) throw wakeError;
      wakeSteps.push('focus');
    },
  };

  return {
    win,
    records,
    scripts,
    get cpuPercent() {
      return cpuPercent;
    },
    set cpuPercent(value) {
      cpuPercent = value;
    },
    set invalidateError(value) {
      invalidateError = value;
    },
    get reloads() {
      return reloads;
    },
    get wakeSteps() {
      return wakeSteps;
    },
    set wakeError(value) {
      wakeError = value;
    },
    get invalidations() {
      return invalidations;
    },
    get timerCount() {
      return timers.size;
    },
    get activeTimerIds() {
      return [...timers.keys()];
    },
    get scheduledTimerCount() {
      return scheduledTimerCount;
    },
    get scheduleDelays() {
      return scheduleDelays;
    },
    get resolveFrame() {
      return resolveFrame;
    },
    get rejectFrame() {
      return rejectFrame;
    },
    schedule(callback, delay) {
      const timer = ++scheduledTimerCount;
      timers.set(timer, callback);
      scheduleDelays.push(delay);
      return timer;
    },
    cancel(timer) {
      timers.delete(timer);
    },
    runTimers() {
      const pending = [...timers.values()];
      timers.clear();
      for (const callback of pending) callback();
    },
    setState(next) {
      if ('focused' in next) focusedState = next.focused;
      if ('visible' in next) visibleState = next.visible;
      if ('minimized' in next) minimizedState = next.minimized;
      if ('loading' in next) loadingState = next.loading;
    },
  };
}

describe('probeWindowPaint', () => {
  it('finishes cleanly when requestAnimationFrame resumes', async () => {
    const probe = makeProbeWindow();
    probeWindowPaint({
      win: probe.win,
      reason: 'focus',
      record: (entry) => probe.records.push(entry),
      schedule: probe.schedule,
      cancel: probe.cancel,
    });

    assert.equal(probe.invalidations, 1);
    assert.match(probe.scripts[0], /requestAnimationFrame\(\(\) => requestAnimationFrame/);
    probe.resolveFrame();
    await Promise.resolve();
    probe.runTimers();

    assert.deepEqual(probe.records, []);
    assert.equal(probe.reloads, 0);
  });

  it('does not overlap probes for the same window', async () => {
    const probe = makeProbeWindow();
    const run = () =>
      probeWindowPaint({
        win: probe.win,
        reason: 'focus',
        record: (entry) => probe.records.push(entry),
        schedule: probe.schedule,
        cancel: probe.cancel,
      });

    run();
    run();
    assert.equal(probe.invalidations, 2);
    assert.equal(probe.scripts.length, 1);

    probe.resolveFrame();
    await Promise.resolve();
    run();
    assert.equal(probe.invalidations, 4);
    assert.equal(probe.scripts.length, 2);
  });

  it('records a reuse invalidate failure without starting another script', () => {
    const probe = makeProbeWindow();
    const run = (reason) =>
      probeWindowPaint({
        win: probe.win,
        reason,
        record: (entry) => probe.records.push(entry),
        schedule: probe.schedule,
        cancel: probe.cancel,
      });

    run('show');
    probe.invalidateError = new Error('invalidate failed');
    run('focus');

    assert.equal(probe.records[0].message, 'Window paint probe reuse invalidate failed');
    assert.equal(probe.records[0].data.reason, 'focus');
    assert.equal(probe.records[0].data.error, 'invalidate failed');
    assert.equal(probe.scripts.length, 1);
    assert.equal(probe.timerCount, 1);
  });

  it('uses the latest event reason for an active probe timeout', () => {
    const probe = makeProbeWindow();
    const run = (reason) =>
      probeWindowPaint({
        win: probe.win,
        reason,
        record: (entry) => probe.records.push(entry),
        schedule: probe.schedule,
        cancel: probe.cancel,
      });

    run('show');
    run('display-metrics-changed');
    probe.runTimers();

    assert.equal(probe.records[0].message, 'Window paint probe timed out');
    assert.equal(probe.records[0].data.reason, 'display-metrics-changed');
  });

  it('wakes a focused window when no frame arrives', () => {
    const probe = makeProbeWindow();
    probeWindowPaint({
      win: probe.win,
      reason: 'focus',
      record: (entry) => probe.records.push(entry),
      schedule: probe.schedule,
      cancel: probe.cancel,
    });

    probe.runTimers();

    assert.equal(probe.reloads, 0);
    assert.deepEqual(probe.wakeSteps, ['hide', 'show', 'focus']);
    assert.deepEqual(
      probe.records.map((entry) => entry.message),
      ['Window paint probe timed out', 'Waking window after frozen compositor'],
    );
  });

  it('does not wake repeatedly during the cooldown window', () => {
    const probe = makeProbeWindow();
    let currentTime = 1_000;
    const run = () =>
      probeWindowPaint({
        win: probe.win,
        reason: 'focus',
        record: (entry) => probe.records.push(entry),
        now: () => currentTime,
        schedule: probe.schedule,
        cancel: probe.cancel,
      });

    run();
    probe.runTimers();
    assert.deepEqual(probe.wakeSteps, ['hide', 'show', 'focus']);

    currentTime += 1_000;
    run();
    probe.runTimers();
    assert.deepEqual(probe.wakeSteps, ['hide', 'show', 'focus']);
    assert.equal(probe.records.at(-1).message, 'Window wake suppressed by cooldown');

    currentTime += 60_000;
    run();
    probe.runTimers();
    assert.deepEqual(probe.wakeSteps, ['hide', 'show', 'focus', 'hide', 'show', 'focus']);
  });

  it('treats a backward clock jump as an expired cooldown', () => {
    const probe = makeProbeWindow();
    let currentTime = 10_000;
    const run = () =>
      probeWindowPaint({
        win: probe.win,
        reason: 'focus',
        record: (entry) => probe.records.push(entry),
        now: () => currentTime,
        schedule: probe.schedule,
        cancel: probe.cancel,
      });

    run();
    probe.runTimers();
    currentTime -= 1_000;
    run();
    probe.runTimers();

    assert.equal(probe.reloads, 0);
    assert.deepEqual(probe.wakeSteps, ['hide', 'show', 'focus', 'hide', 'show', 'focus']);
  });

  it('samples CPU at probe start to establish a baseline', () => {
    const probe = makeProbeWindow();
    let samples = 0;
    probeWindowPaint({
      win: probe.win,
      reason: 'focus',
      record: (entry) => probe.records.push(entry),
      getRendererCpuPercent: () => {
        samples += 1;
        return 0;
      },
      schedule: probe.schedule,
      cancel: probe.cancel,
    });

    assert.equal(samples, 1);
    probe.runTimers();
    assert.equal(samples, 2);
  });

  it('wakes after the renderer stays busy past the retry limit', () => {
    const probe = makeProbeWindow();
    probe.cpuPercent = 75;
    const run = () =>
      probeWindowPaint({
        win: probe.win,
        reason: 'focus',
        record: (entry) => probe.records.push(entry),
        getRendererCpuPercent: () => probe.cpuPercent,
        schedule: probe.schedule,
        cancel: probe.cancel,
      });

    run();
    probe.runTimers();

    assert.equal(probe.reloads, 0);
    assert.deepEqual(probe.wakeSteps, []);
    assert.equal(probe.records.at(-1).message, 'Window wake suppressed by renderer activity');

    probe.runTimers();
    assert.deepEqual(probe.wakeSteps, []);

    probe.runTimers();
    assert.equal(probe.reloads, 0);
    assert.deepEqual(probe.wakeSteps, ['hide', 'show', 'focus']);
    assert.deepEqual(
      probe.records.slice(-2).map((entry) => entry.message),
      ['Renderer busy retry limit reached', 'Waking window after frozen compositor'],
    );
  });

  it('wakes when the renderer becomes idle before the retry limit', () => {
    const probe = makeProbeWindow();
    probe.cpuPercent = 75;
    const run = () =>
      probeWindowPaint({
        win: probe.win,
        reason: 'focus',
        record: (entry) => probe.records.push(entry),
        getRendererCpuPercent: () => probe.cpuPercent,
        schedule: probe.schedule,
        cancel: probe.cancel,
      });

    run();
    probe.runTimers();
    probe.cpuPercent = 0;
    probe.runTimers();

    assert.equal(probe.reloads, 0);
    assert.deepEqual(probe.wakeSteps, ['hide', 'show', 'focus']);
    assert.equal(probe.records.at(-1).message, 'Waking window after frozen compositor');
  });

  it('records a failed renderer probe without throwing', async () => {
    const probe = makeProbeWindow();
    probeWindowPaint({
      win: probe.win,
      reason: 'focus',
      record: (entry) => probe.records.push(entry),
      schedule: probe.schedule,
      cancel: probe.cancel,
    });

    probe.rejectFrame(new Error('renderer gone'));
    await Promise.resolve();

    assert.equal(probe.records[0].message, 'Window paint probe failed');
    assert.equal(probe.records[0].data.error, 'renderer gone');
    assert.equal(probe.reloads, 0);
    assert.equal(probe.scripts.length, 1);
  });

  it('starts a fresh probe when an old script rejects after a new window event', async () => {
    const probe = makeProbeWindow();
    const run = () =>
      probeWindowPaint({
        win: probe.win,
        reason: 'focus',
        record: (entry) => probe.records.push(entry),
        schedule: probe.schedule,
        cancel: probe.cancel,
      });

    run();
    run();
    probe.rejectFrame(new Error('navigation'));
    await Promise.resolve();

    assert.equal(probe.records[0].message, 'Window paint probe failed');
    assert.equal(probe.scripts.length, 2);
    assert.equal(probe.timerCount, 1);

    probe.resolveFrame();
    await Promise.resolve();
    probe.runTimers();
    assert.equal(probe.reloads, 0);
  });

  it('starts a fresh probe when an old script resolves after a new window event', async () => {
    const probe = makeProbeWindow();
    const run = () =>
      probeWindowPaint({
        win: probe.win,
        reason: 'focus',
        record: (entry) => probe.records.push(entry),
        schedule: probe.schedule,
        cancel: probe.cancel,
      });

    run();
    run();
    probe.resolveFrame();
    await Promise.resolve();

    assert.equal(probe.scripts.length, 2);
    assert.equal(probe.timerCount, 1);

    probe.resolveFrame();
    await Promise.resolve();
    probe.runTimers();
    assert.equal(probe.reloads, 0);
  });

  it('reuses one pending script and re-arms after focus returns', () => {
    const probe = makeProbeWindow();
    const run = () =>
      probeWindowPaint({
        win: probe.win,
        reason: 'display-metrics-changed',
        record: (entry) => probe.records.push(entry),
        schedule: probe.schedule,
        cancel: probe.cancel,
      });

    probe.setState({ focused: false });
    run();
    assert.equal(probe.timerCount, 1);
    probe.runTimers();
    assert.equal(probe.reloads, 0);
    assert.equal(probe.records[0].level, 'info');
    assert.equal(probe.records[0].data.focused, false);

    probe.setState({ focused: true });
    run();
    assert.equal(probe.timerCount, 1);
    probe.runTimers();

    assert.equal(probe.reloads, 0);
    assert.deepEqual(probe.wakeSteps, ['hide', 'show', 'focus']);
    assert.equal(probe.scripts.length, 1);
  });

  it('restarts the pending timeout when a new window event arrives', () => {
    const probe = makeProbeWindow();
    const run = () =>
      probeWindowPaint({
        win: probe.win,
        reason: 'display-metrics-changed',
        record: (entry) => probe.records.push(entry),
        schedule: probe.schedule,
        cancel: probe.cancel,
      });

    run();
    const staleTimer = probe.scheduledTimerCount;
    probe.setState({ focused: false });
    run();
    probe.setState({ focused: true });
    run();

    assert.equal(probe.timerCount, 1);
    assert.deepEqual(probe.activeTimerIds, [3]);
    assert.equal(probe.scheduledTimerCount, 3);
    assert.equal(probe.scripts.length, 1);
    assert.equal(probe.invalidations, 3);
    assert.equal(staleTimer, 1);
    probe.runTimers();
    assert.equal(probe.reloads, 0);
    assert.deepEqual(probe.wakeSteps, ['hide', 'show', 'focus']);
  });

  it('caps repeated timeout restarts at the original probe deadline', () => {
    const probe = makeProbeWindow();
    let currentTime = 0;
    const run = () =>
      probeWindowPaint({
        win: probe.win,
        reason: 'focus',
        record: (entry) => probe.records.push(entry),
        now: () => currentTime,
        schedule: probe.schedule,
        cancel: probe.cancel,
      });

    run();
    currentTime = 4_000;
    run();
    currentTime = 9_000;
    run();
    currentTime = 13_000;
    run();

    assert.deepEqual(probe.scheduleDelays, [5_000, 5_000, 5_000, 2_000]);
  });

  it('does not reload while the main frame is still loading', () => {
    const probe = makeProbeWindow({ loading: true });
    const run = () =>
      probeWindowPaint({
        win: probe.win,
        reason: 'show',
        record: (entry) => probe.records.push(entry),
        schedule: probe.schedule,
        cancel: probe.cancel,
      });

    run();
    probe.runTimers();

    assert.equal(probe.reloads, 0);
    assert.equal(probe.records[0].message, 'Window paint probe deferred while loading');
    assert.equal(probe.timerCount, 0);

    probe.setState({ loading: false });
    run();
    probe.runTimers();
    assert.equal(probe.reloads, 0);
    assert.deepEqual(probe.wakeSteps, ['hide', 'show', 'focus']);
  });

  it('records a failed wake instead of throwing from the timer', () => {
    const probe = makeProbeWindow();
    probe.wakeError = new Error('wake failed');
    probeWindowPaint({
      win: probe.win,
      reason: 'focus',
      record: (entry) => probe.records.push(entry),
      schedule: probe.schedule,
      cancel: probe.cancel,
    });

    assert.doesNotThrow(() => probe.runTimers());
    assert.equal(probe.reloads, 0);
    assert.equal(probe.records.at(-1).message, 'Window wake failed');
    assert.equal(probe.records.at(-1).data.error, 'wake failed');
  });
});

describe('createWindow Electron 45 wiring', () => {
  function readCreateWindowBody() {
    const source = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
    const fnStart = source.indexOf('function createWindow() {');
    assert.ok(fnStart >= 0, 'createWindow must be defined');
    const fnEnd = source.indexOf('\n}\n', fnStart);
    assert.ok(fnEnd > fnStart, 'createWindow closing brace must be found');
    return { source, body: source.slice(fnStart, fnEnd) };
  }

  it('omits removed enableRemoteModule while preserving BrowserWindow security flags', () => {
    const { source, body } = readCreateWindowBody();
    assert.doesNotMatch(source, /\benableRemoteModule\b/);
    assert.match(body, /\bnodeIntegration:\s*false\b/);
    assert.match(body, /\bcontextIsolation:\s*true\b/);
    assert.match(body, /\bsandbox:\s*true\b/);
    assert.match(body, /\bwebSecurity:\s*true\b/);
    assert.match(body, /\ballowRunningInsecureContent:\s*false\b/);
  });

  it('registers single-object did-start-navigation listener using Electron 45 details fields', () => {
    const { body } = readCreateWindowBody();
    const match = body.match(
      /mainWindow\.webContents\.on\('did-start-navigation',\s*\(details\)\s*=>\s*\{([\s\S]*?)\n {2}\}\);/,
    );
    assert.ok(match, 'did-start-navigation must use a single (details) parameter');
    const listenerBody = match[1];
    assert.match(listenerBody, /details\?\.isMainFrame\s*&&\s*!details\?\.isSameDocument/);
    assert.match(listenerBody, /deepLinkCoordinator\.markRendererNotReady\(\)/);
  });

  it('registers single-object console-message listener using Electron 45 details fields', () => {
    const { body } = readCreateWindowBody();
    const match = body.match(
      /mainWindow\.webContents\.on\('console-message',\s*\(details\)\s*=>\s*\{([\s\S]*?)\n {2}\}\);/,
    );
    assert.ok(match, 'console-message must use a single (details) parameter');
    const listenerBody = match[1];
    assert.match(listenerBody, /details\?\.level\s*!==\s*'error'/);
    assert.match(listenerBody, /rendererConsoleErrorBudget\.used\s*>=\s*30/);
    assert.match(listenerBody, /60_000/);
    assert.match(listenerBody, /details\.sourceId/);
    assert.match(listenerBody, /details\.lineNumber/);
    assert.match(listenerBody, /String\(details\.message\s*\?\?\s*''\)\.slice\(0,\s*2000\)/);
    assert.match(listenerBody, /diagLog\.record\(/);
  });

  it('guards will-navigate, will-frame-navigate, and setWindowOpenHandler in createWindow', () => {
    const { body } = readCreateWindowBody();
    assert.match(
      body,
      /mainWindow\.webContents\.on\('will-navigate',\s*\(event,\s*url\)\s*=>\s*\{\s*if\s*\(!isTrustedAppUrl\(url\)\)\s*\{\s*event\.preventDefault\(\);\s*\}\s*\}\);/,
    );
    assert.match(
      body,
      /mainWindow\.webContents\.on\('will-frame-navigate',\s*\(event\)\s*=>\s*\{\s*if\s*\(event\.isMainFrame\)\s*\{\s*if\s*\(!isTrustedAppUrl\(event\.url\)\)\s*\{\s*event\.preventDefault\(\);\s*\}\s*return;\s*\}/,
    );
    assert.match(
      body,
      /mainWindow\.webContents\.setWindowOpenHandler\(\(\{\s*url\s*\}\)\s*=>\s*\{\s*if\s*\(isSafeExternalHttpUrl\(url\)\)\s*\{\s*void shell\.openExternal\(url\);\s*\}\s*return\s*\{\s*action:\s*'deny'\s*\};\s*\}\);/,
    );
  });
});

describe('Electron main navigation, IPC origin, and external URL guards', () => {
  const vm = require('node:vm');
  const mainSource = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');

  function loadMainGuardHelpers() {
    const startMarker = 'const DEV_SERVER_URL =';
    const endMarker = "const { createMcpLocalServer } = require('./mcpLocalServer');";
    const startIdx = mainSource.indexOf(startMarker);
    const endIdx = mainSource.indexOf(endMarker);
    assert.ok(startIdx >= 0 && endIdx > startIdx, 'guard helper block must exist in main.js');
    const block = mainSource.slice(startIdx, endIdx);

    const registeredHandlers = new Map();
    const sandbox = {
      path,
      pathToFileURL: require('node:url').pathToFileURL,
      __dirname,
      process,
      URL,
      isDev: false,
      mainWindow: null,
      ipcMain: {
        handle(channel, fn) {
          registeredHandlers.set(channel, fn);
        },
      },
      setMainWindow(win) {
        sandbox.mainWindow = win;
      },
      setActiveAppIndexUrl: null,
    };

    vm.runInNewContext(
      `${block}
      this.exports = {
        normalizeFilePathname,
        isTrustedAppUrl,
        isSafeExternalHttpUrl,
        isTrustedIpcSender,
        handleTrustedIpc,
        setActiveAppIndexUrl(nextUrl) { activeAppIndexUrl = nextUrl; },
      };`,
      sandbox,
    );

    return {
      ...sandbox.exports,
      setMainWindow: sandbox.setMainWindow,
      registeredHandlers,
    };
  }

  it('isTrustedAppUrl validates exact prod dist/index.html file URL (ignoring query/hash, supporting Windows/POSIX) and dev server origin', () => {
    const { isTrustedAppUrl } = loadMainGuardHelpers();

    // Production POSIX
    const posixIndex = 'file:///Applications/GitHub%20Stars/resources/app.asar/dist/index.html';
    assert.equal(
      isTrustedAppUrl(posixIndex, { isDev: false, trustedFileUrl: posixIndex, platform: 'darwin' }),
      true,
    );
    assert.equal(
      isTrustedAppUrl(`${posixIndex}?tab=stars#/settings`, {
        isDev: false,
        trustedFileUrl: posixIndex,
        platform: 'darwin',
      }),
      true,
    );
    assert.equal(
      isTrustedAppUrl('file:///Applications/GitHub Stars/resources/app.asar/dist/index.html', {
        isDev: false,
        trustedFileUrl: posixIndex,
        platform: 'darwin',
      }),
      true,
    );
    assert.equal(
      isTrustedAppUrl('file:///etc/passwd', {
        isDev: false,
        trustedFileUrl: posixIndex,
        platform: 'darwin',
      }),
      false,
    );
    assert.equal(
      isTrustedAppUrl('file:///Applications/GitHub%20Stars/resources/app.asar/dist/other.html', {
        isDev: false,
        trustedFileUrl: posixIndex,
        platform: 'darwin',
      }),
      false,
    );
    assert.equal(
      isTrustedAppUrl(
        'file://evil.example/Applications/GitHub%20Stars/resources/app.asar/dist/index.html',
        {
          isDev: false,
          trustedFileUrl: posixIndex,
          platform: 'darwin',
        },
      ),
      false,
    );
    assert.equal(
      isTrustedAppUrl('https://evil.example/', {
        isDev: false,
        trustedFileUrl: posixIndex,
        platform: 'darwin',
      }),
      false,
    );

    // Production Windows (drive letter / case-insensitivity)
    const winIndex =
      'file:///C:/Program%20Files/GitHubStarsManager/resources/app.asar/dist/index.html';
    assert.equal(
      isTrustedAppUrl(
        'file:///c:/program%20files/githubstarsmanager/resources/app.asar/dist/index.html#home',
        {
          isDev: false,
          trustedFileUrl: winIndex,
          platform: 'win32',
        },
      ),
      true,
    );
    assert.equal(
      isTrustedAppUrl(
        'file:///D:/Program%20Files/GitHubStarsManager/resources/app.asar/dist/index.html',
        {
          isDev: false,
          trustedFileUrl: winIndex,
          platform: 'win32',
        },
      ),
      false,
    );

    // Development mode (Vite dev server)
    assert.equal(isTrustedAppUrl('http://localhost:5173/', { isDev: true }), true);
    assert.equal(isTrustedAppUrl('http://localhost:5173/settings?x=1#top', { isDev: true }), true);
    assert.equal(isTrustedAppUrl('http://localhost:5174/', { isDev: true }), false);
    assert.equal(isTrustedAppUrl('https://evil.example/', { isDev: true }), false);
    assert.equal(isTrustedAppUrl(posixIndex, { isDev: true }), false);
  });

  it('isSafeExternalHttpUrl allows https, http://localhost, 127.0.0.1, and LAN http URLs while blocking non-HTTP(S) schemes', () => {
    const { isSafeExternalHttpUrl } = loadMainGuardHelpers();

    // Allowed
    assert.equal(isSafeExternalHttpUrl('https://github.com/AmintaCCCP/GithubStarsManager'), true);
    assert.equal(isSafeExternalHttpUrl('http://localhost:3000/dashboard'), true);
    assert.equal(isSafeExternalHttpUrl('http://127.0.0.1:8080/api'), true);
    assert.equal(isSafeExternalHttpUrl('http://192.168.1.10:5244/dav'), true);
    assert.equal(isSafeExternalHttpUrl('http://10.0.0.5/docs'), true);

    // Blocked
    assert.equal(isSafeExternalHttpUrl('file:///etc/passwd'), false);
    assert.equal(isSafeExternalHttpUrl('file:///C:/Windows/System32/calc.exe'), false);
    assert.equal(isSafeExternalHttpUrl('irc://irc.libera.chat/room'), false);
    assert.equal(isSafeExternalHttpUrl('ircs://irc.libera.chat/room'), false);
    assert.equal(isSafeExternalHttpUrl('xmpp:user@example.com'), false);
    assert.equal(isSafeExternalHttpUrl('javascript:alert(1)'), false);
    assert.equal(isSafeExternalHttpUrl('smb://192.168.1.1/share'), false);
    assert.equal(isSafeExternalHttpUrl('data:text/html,<script>alert(1)</script>'), false);
    assert.equal(isSafeExternalHttpUrl(''), false);
    assert.equal(isSafeExternalHttpUrl(null), false);
  });

  it('isTrustedIpcSender and handleTrustedIpc enforce mainFrame identity and senderFrame.url', async () => {
    const helpers = loadMainGuardHelpers();
    const trustedUrl = 'file:///app/dist/index.html';
    helpers.setActiveAppIndexUrl(trustedUrl);

    const mainFrame = { url: `${trustedUrl}#/stars` };
    const subframe = { url: 'gsm-plugin://demo-plugin/index.html' };
    const untrustedMainFrame = { url: 'https://evil.example/' };
    const webContents = { mainFrame };
    helpers.setMainWindow({ isDestroyed: () => false, webContents });

    assert.equal(helpers.isTrustedIpcSender({ sender: webContents, senderFrame: mainFrame }), true);
    assert.equal(helpers.isTrustedIpcSender({ sender: webContents, senderFrame: subframe }), false);
    assert.equal(
      helpers.isTrustedIpcSender({ sender: webContents, senderFrame: untrustedMainFrame }),
      false,
    );
    assert.equal(helpers.isTrustedIpcSender({ sender: {}, senderFrame: mainFrame }), false);

    helpers.handleTrustedIpc('test:channel', () => 'ok');
    const handler = helpers.registeredHandlers.get('test:channel');
    assert.equal(handler({ sender: webContents, senderFrame: mainFrame }), 'ok');
    assert.throws(
      () => handler({ sender: webContents, senderFrame: untrustedMainFrame }),
      /Unauthorized IPC sender/,
    );
  });

  it('guards every ipcMain.handle and ipcMain.on in electron/main.js and validates plugins:runAction external URLs', () => {
    // Only handleTrustedIpc itself and the 5 explicit isMainPluginFrame handlers may call ipcMain.handle directly.
    const directHandleCalls = [
      ...mainSource.matchAll(/ipcMain\.handle\(\s*(['"`])([^'"`]+)\1/g),
    ].map((m) => m[2]);
    assert.deepEqual(directHandleCalls.sort(), [
      'plugins:configureWebSearch',
      'plugins:getPage',
      'plugins:getSearchEndpoint',
      'plugins:requestPageCapability',
      'plugins:searchWeb',
    ]);
    assert.match(
      mainSource,
      /function isMainPluginFrame\(event\)\s*\{\s*return isTrustedIpcSender\(event\);\s*\}/,
    );
    assert.match(
      mainSource,
      /ipcMain\.on\('diagnostics:flush',\s*\(event,\s*payload\)\s*=>\s*\{\s*if\s*\(!isTrustedIpcSender\(event\)\)\s*return;/,
    );
    assert.match(
      mainSource,
      /if\s*\(operation\.success\s*&&\s*operation\.result\.type\s*===\s*'open-external'\)\s*\{\s*if\s*\(!isSafeExternalHttpUrl\(operation\.result\.url\)\)/,
    );
  });

  it('electron/preload.js exposes window.electronAPI only for main frame on trusted app origin/URL', () => {
    const preloadSource = fs.readFileSync(path.join(__dirname, 'preload.js'), 'utf8');

    function runPreload({ isMainFrame, location, nodeEnv = 'production', platform = 'darwin' }) {
      let exposedKey = null;
      const sandbox = {
        require(mod) {
          if (mod === 'electron') {
            return {
              contextBridge: {
                exposeInMainWorld(key) {
                  exposedKey = key;
                },
              },
              ipcRenderer: {
                invoke: () => {},
                send: () => {},
                on: () => {},
                removeListener: () => {},
              },
            };
          }
          throw new Error(`Unexpected require in sandboxed preload: ${mod}`);
        },
        process: {
          isMainFrame,
          platform,
          env: { NODE_ENV: nodeEnv },
        },
        window: { location },
        decodeURIComponent,
        String,
      };
      vm.runInNewContext(preloadSource, sandbox);
      return exposedKey;
    }

    // Trusted prod main frame (POSIX & Windows)
    assert.equal(
      runPreload({
        isMainFrame: true,
        location: { protocol: 'file:', hostname: '', pathname: '/app/dist/index.html' },
      }),
      'electronAPI',
    );
    assert.equal(
      runPreload({
        isMainFrame: true,
        platform: 'win32',
        location: {
          protocol: 'file:',
          hostname: '',
          pathname: '/C:/Program%20Files/App/dist/Index.html',
        },
      }),
      'electronAPI',
    );

    // Trusted dev main frame
    assert.equal(
      runPreload({
        isMainFrame: true,
        nodeEnv: 'development',
        location: {
          protocol: 'http:',
          origin: 'http://localhost:5173',
          hostname: 'localhost',
          pathname: '/',
        },
      }),
      'electronAPI',
    );

    // Untrusted cases: subframe, remote origin, wrong file path, remote file host
    assert.equal(
      runPreload({
        isMainFrame: false,
        location: { protocol: 'file:', hostname: '', pathname: '/app/dist/index.html' },
      }),
      null,
    );
    assert.equal(
      runPreload({
        isMainFrame: true,
        location: {
          protocol: 'https:',
          origin: 'https://evil.example',
          hostname: 'evil.example',
          pathname: '/dist/index.html',
        },
      }),
      null,
    );
    assert.equal(
      runPreload({
        isMainFrame: true,
        location: { protocol: 'file:', hostname: 'evil.example', pathname: '/app/dist/index.html' },
      }),
      null,
    );
    assert.equal(
      runPreload({
        isMainFrame: true,
        location: { protocol: 'file:', hostname: '', pathname: '/etc/passwd' },
      }),
      null,
    );
    assert.equal(
      runPreload({
        isMainFrame: true,
        nodeEnv: 'development',
        location: {
          protocol: 'http:',
          origin: 'http://evil.example:5173',
          hostname: 'evil.example',
          pathname: '/',
        },
      }),
      null,
    );
  });
});

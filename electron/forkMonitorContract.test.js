'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const PRELOAD_PATH = path.join(__dirname, 'preload.js');
const MAIN_PATH = path.join(__dirname, 'main.js');

function loadPreloadExposedApi() {
  const source = fs.readFileSync(PRELOAD_PATH, 'utf8');
  const exposed = {};
  const invokeCalls = [];
  const listeners = new Map();

  const ipcRenderer = {
    invoke: (channel, ...args) => {
      invokeCalls.push({ channel, args });
      return Promise.resolve({ channel, args });
    },
    send: () => {},
    on: (channel, handler) => {
      if (!listeners.has(channel)) listeners.set(channel, new Set());
      listeners.get(channel).add(handler);
    },
    removeListener: (channel, handler) => {
      listeners.get(channel)?.delete(handler);
    },
  };

  const contextBridge = {
    exposeInMainWorld: (key, value) => {
      exposed[key] = value;
    },
  };

  const sandbox = {
    require: (id) => {
      if (id === 'electron') {
        return { contextBridge, ipcRenderer };
      }
      return require(id);
    },
    process: {
      ...process,
      isMainFrame: true,
      env: { ...process.env, NODE_ENV: 'production' },
    },
    window: {
      location: {
        protocol: 'file:',
        hostname: '',
        pathname: '/app/dist/index.html',
      },
    },
    console,
  };

  vm.runInNewContext(source, sandbox, { filename: PRELOAD_PATH });
  return { exposed, invokeCalls, listeners };
}

function loadMainForkMonitorRuntime({ fetchImpl, language = 'zh' } = {}) {
  const mainSource = fs.readFileSync(MAIN_PATH, 'utf8');
  const startMarker = '// ── Electron Main-Process Fork Scheduled Monitor (read-only Compare) ──';
  const endMarker = '// ── MCP local server (read-only tools for agents) ──';
  const startIdx = mainSource.indexOf(startMarker);
  const endIdx = mainSource.indexOf(endMarker);
  assert.ok(
    startIdx >= 0 && endIdx > startIdx,
    'ForkMonitor section must exist in electron/main.js',
  );

  const section = mainSource.slice(startIdx, endIdx);
  const handlers = new Map();
  const sentEvents = [];
  const notifications = [];
  let restoreCalls = 0;

  class FakeNotification {
    static isSupported() {
      return true;
    }
    constructor(opts) {
      this.opts = opts;
      this.handlers = new Map();
      this.shown = false;
      notifications.push(this);
    }
    on(event, fn) {
      this.handlers.set(event, fn);
    }
    show() {
      this.shown = true;
    }
    click() {
      const fn = this.handlers.get('click');
      if (fn) fn();
    }
  }

  const sandbox = {
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Promise,
    Error,
    AbortSignal,
    encodeURIComponent,
    setInterval,
    clearInterval,
    console,
    Notification: FakeNotification,
    desktopPrefs: { language },
    mainWindow: {
      isDestroyed: () => false,
      webContents: {
        send: (channel, payload) => {
          sentEvents.push({ channel, payload });
        },
      },
    },
    restoreMainWindow: () => {
      restoreCalls += 1;
    },
    getFetchDispatcher: () => undefined,
    isValidElectronRepoSegment: (seg) =>
      typeof seg === 'string' && /^[A-Za-z0-9._-]+$/.test(seg) && seg !== '.' && seg !== '..',
    isElectronQuietHours: () => false,
    normalizeLanguage: (lang) => (typeof lang === 'string' && lang.trim() ? lang.trim() : 'zh'),
    undiciFetchTapped: (...args) => fetchImpl(...args),
    handleTrustedIpc: (channel, handler) => {
      handlers.set(channel, handler);
    },
  };

  vm.runInNewContext(section, sandbox, { filename: 'electron/main.js#forkMonitor' });
  return {
    handlers,
    sentEvents,
    notifications,
    getRestoreCalls: () => restoreCalls,
  };
}

test('preload.js exposes the exact ElectronForkMonitorBridge methods and IPC channels', async () => {
  const { exposed, invokeCalls, listeners } = loadPreloadExposedApi();
  const bridge = exposed.electronAPI?.forkMonitor;

  assert.ok(bridge, 'electronAPI.forkMonitor must be exposed');
  assert.deepEqual(
    Object.keys(bridge).sort(),
    ['clearAuth', 'getStatus', 'onFocusForks', 'onResult', 'runNow', 'syncConfig'].sort(),
  );

  const samplePayload = { accountKey: 'alice', enabled: true, authToken: 'tok_demo' };
  await bridge.syncConfig(samplePayload);
  await bridge.getStatus();
  await bridge.runNow();
  await bridge.clearAuth();

  assert.deepEqual(
    invokeCalls.map((c) => c.channel),
    [
      'forkMonitor:syncConfig',
      'forkMonitor:getStatus',
      'forkMonitor:runNow',
      'forkMonitor:clearAuth',
    ],
  );
  assert.deepEqual(invokeCalls[0].args, [samplePayload]);

  const receivedResults = [];
  const unsubResult = bridge.onResult((event) => receivedResults.push(event));
  assert.equal(listeners.get('forkMonitor:onResult')?.size, 1);
  for (const fn of listeners.get('forkMonitor:onResult')) {
    fn({}, { accountKey: 'alice', summary: { checkedCount: 1 }, snapshots: {} });
  }
  assert.equal(receivedResults.length, 1);
  assert.equal(receivedResults[0].accountKey, 'alice');
  unsubResult();
  assert.equal(listeners.get('forkMonitor:onResult')?.size, 0);

  let focusCount = 0;
  const unsubFocus = bridge.onFocusForks(() => {
    focusCount += 1;
  });
  assert.equal(listeners.get('fork-monitor:focus-forks')?.size, 1);
  for (const fn of listeners.get('fork-monitor:focus-forks')) {
    fn({});
  }
  assert.equal(focusCount, 1);
  unsubFocus();
  assert.equal(listeners.get('fork-monitor:focus-forks')?.size, 0);
});

test('main.js forkMonitor IPC handlers match renderer input/output contract, notification click, and clearAuth', async () => {
  const fetchedUrls = [];
  const authHeaders = [];
  const runtime = loadMainForkMonitorRuntime({
    fetchImpl: async (url, options) => {
      fetchedUrls.push(String(url));
      authHeaders.push(options?.headers?.Authorization);
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          status: 'behind',
          behind_by: 4,
          ahead_by: 0,
          html_url: 'https://github.com/alice/demo-fork/compare/upstream:main...main',
        }),
      };
    },
  });

  // Verify main.js registers all channels invoked by preload.js
  assert.equal(runtime.handlers.has('forkMonitor:syncConfig'), true);
  assert.equal(runtime.handlers.has('forkMonitor:getStatus'), true);
  assert.equal(runtime.handlers.has('forkMonitor:runNow'), true);
  assert.equal(runtime.handlers.has('forkMonitor:clearAuth'), true);

  const syncConfig = runtime.handlers.get('forkMonitor:syncConfig');
  const getStatus = runtime.handlers.get('forkMonitor:getStatus');
  const runNow = runtime.handlers.get('forkMonitor:runNow');
  const clearAuth = runtime.handlers.get('forkMonitor:clearAuth');

  // Sync using the exact renderer ElectronForkMonitorConfigPayload shape
  const syncRes = syncConfig(null, {
    accountKey: 'alice',
    enabled: true,
    intervalMinutes: 60,
    desktopNotificationEnabled: true,
    aggregateSummary: true,
    quietHours: { enabled: false, start: '23:00', end: '08:00' },
    forks: [
      {
        id: 101,
        full_name: 'alice/demo-fork',
        default_branch: 'trunk',
        parent_default_branch: 'master',
        archived: false,
        parent: {
          full_name: 'upstream/demo-fork',
          html_url: 'https://github.com/upstream/demo-fork',
        },
        source: null,
      },
    ],
    authToken: 'tok_renderer_secret',
    previousSyncMap: { 101: { status: 'identical', behindBy: 0 } },
    language: 'en',
  });

  assert.equal(syncRes.success, true);
  assert.equal(syncRes.status.enabled, true);
  assert.equal(syncRes.status.running, false);
  assert.equal(syncRes.status.accountKey, 'alice');
  assert.equal(syncRes.status.intervalMinutes, 60);
  assert.ok(typeof syncRes.status.nextRunAt === 'string');

  const statusBeforeRun = getStatus();
  assert.equal(statusBeforeRun.running, false);
  assert.equal(statusBeforeRun.enabled, true);
  assert.equal(statusBeforeRun.accountKey, 'alice');

  // Run now: should read target.parent.full_name directly (1 compare call, no extra /repos fetch)
  const runRes = await runNow();
  assert.equal(runRes.success, true);
  assert.equal(runRes.summary.checkedCount, 1);
  assert.equal(runRes.summary.behindCount, 1);
  assert.deepEqual(Array.from(runRes.summary.newlyDetectedRepos), ['alice/demo-fork']);
  assert.equal(fetchedUrls.length, 1);
  assert.ok(
    fetchedUrls[0].includes('/repos/alice/demo-fork/compare/upstream:master...alice:trunk'),
  );
  assert.equal(authHeaders[0], 'Bearer tok_renderer_secret');

  // Result event sent to renderer on forkMonitor:onResult
  const resultEvent = runtime.sentEvents.find((e) => e.channel === 'forkMonitor:onResult');
  assert.ok(resultEvent, 'main.js must emit forkMonitor:onResult');
  assert.equal(resultEvent.payload.accountKey, 'alice');
  assert.equal(resultEvent.payload.summary.behindCount, 1);
  assert.equal(resultEvent.payload.snapshots[101].status, 'behind');
  assert.equal(resultEvent.payload.snapshots[101].behindBy, 4);

  // Notification uses synced language ('en') and clicking it sends fork-monitor:focus-forks
  assert.equal(runtime.notifications.length, 1);
  assert.equal(runtime.notifications[0].opts.title, 'Fork upstream updates');
  runtime.notifications[0].click();
  assert.equal(runtime.getRestoreCalls(), 1);
  const focusEvent = runtime.sentEvents.find((e) => e.channel === 'fork-monitor:focus-forks');
  assert.ok(focusEvent, 'clicking notification must emit fork-monitor:focus-forks');

  // clearAuth stops scheduler, wipes token, and prevents subsequent polls
  const clearRes = clearAuth();
  assert.equal(clearRes.success, true);
  const statusAfterClear = getStatus();
  assert.equal(statusAfterClear.enabled, false);
  assert.equal(statusAfterClear.nextRunAt, null);
  assert.equal(statusAfterClear.accountKey, null);
  assert.equal(statusAfterClear.lastSummary, null);

  const runAfterClear = await runNow();
  assert.equal(runAfterClear.success, false);
  assert.equal(runAfterClear.skipped, true);
});

test('main.js flags a pinned branch with no same-named upstream branch as upstream_missing', async () => {
  const runtime = loadMainForkMonitorRuntime({
    fetchImpl: async (url) => {
      const href = String(url);
      if (href.includes('/compare/upstream:feat/local-only...alice:feat/local-only')) {
        return {
          ok: false,
          status: 404,
          headers: new Headers(),
          json: async () => ({ message: 'Not Found' }),
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({ status: 'identical', behind_by: 0, ahead_by: 0 }),
      };
    },
  });

  runtime.handlers.get('forkMonitor:syncConfig')(null, {
    accountKey: 'alice',
    enabled: true,
    intervalMinutes: 60,
    desktopNotificationEnabled: false,
    aggregateSummary: true,
    quietHours: { enabled: false, start: '23:00', end: '08:00' },
    forks: [
      {
        id: 101,
        full_name: 'alice/demo-fork',
        default_branch: 'main',
        parent_default_branch: 'main',
        tracked_branches: ['feat/local-only'],
        archived: false,
        parent: {
          full_name: 'upstream/demo-fork',
          html_url: 'https://github.com/upstream/demo-fork',
        },
        source: null,
      },
    ],
    authToken: 'tok_renderer_secret',
    language: 'en',
  });

  const runRes = await runtime.handlers.get('forkMonitor:runNow')();
  assert.equal(runRes.success, true);

  const resultEvent = runtime.sentEvents.find((e) => e.channel === 'forkMonitor:onResult');
  assert.ok(resultEvent, 'main.js must emit forkMonitor:onResult');
  assert.equal(resultEvent.payload.snapshots[101].status, 'identical');
  assert.equal(
    resultEvent.payload.branchSnapshots[101]['feat/local-only'].status,
    'upstream_missing',
  );
});

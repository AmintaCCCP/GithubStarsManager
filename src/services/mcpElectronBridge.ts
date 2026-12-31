/**
 * Long-lived Electron MCP lifecycle bridge.
 * Keeps local MCP start/stop + incremental data snapshots in sync for the whole app session,
 * not only while the MCP settings panel is mounted.
 */
import { useAppStore } from '../store/useAppStore';
import { normalizeMcpHost } from '../utils/mcpHost';
import { isElectron } from './electronProxy';
import { backend } from './backendAdapter';
import { logger } from './logger';
import { createMcpSnapshotTracker } from './mcpSnapshot';

export type McpRuntimeStatus = 'stopped' | 'starting' | 'running' | 'error';

export interface McpRuntimeState {
  status: McpRuntimeStatus;
  error: string | null;
  url: string | null;
}

const INITIAL_RUNTIME_STATE: McpRuntimeState = {
  status: 'stopped',
  error: null,
  url: null,
};

let started = false;
let unsub: (() => void) | null = null;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
/** Serialize setConfig → pushSnapshot/patchSnapshot → start/stop so concurrent store updates don't race. */
let chain: Promise<void> = Promise.resolve();
let lastConfigSignature: string | null = null;
let lastConfigHostPort: string | null = null;
let serverRunning = false;
let stoppedForBackend = false;
let bridgeEpoch = 0;

const snapshotTracker = createMcpSnapshotTracker();
let runtimeState: McpRuntimeState = { ...INITIAL_RUNTIME_STATE };
const runtimeListeners = new Set<(state: McpRuntimeState) => void>();

function setRuntimeState(next: McpRuntimeState): void {
  if (
    runtimeState.status === next.status &&
    runtimeState.error === next.error &&
    runtimeState.url === next.url
  ) {
    return;
  }
  runtimeState = next;
  for (const listener of runtimeListeners) {
    listener(runtimeState);
  }
}

export function getMcpRuntimeState(): McpRuntimeState {
  return runtimeState;
}

export function subscribeMcpRuntimeState(listener: (state: McpRuntimeState) => void): () => void {
  runtimeListeners.add(listener);
  return () => {
    runtimeListeners.delete(listener);
  };
}

function resetSyncState(): void {
  lastConfigSignature = null;
  lastConfigHostPort = null;
  snapshotTracker.reset();
  serverRunning = false;
  stoppedForBackend = false;
  setRuntimeState({ ...INITIAL_RUNTIME_STATE });
}

function clearDebounce(): void {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
}

function enqueue(task: () => Promise<void>): Promise<void> {
  chain = chain.then(task).catch((err) => {
    logger.warn('mcp.bridge', 'Electron MCP lifecycle step failed', {
      error: err instanceof Error ? err.message : String(err),
    });
  });
  return chain;
}

async function pushLifecycle(epoch: number): Promise<void> {
  if (epoch !== bridgeEpoch) return;
  if (!isElectron() || !window.electronAPI?.mcp) return;
  const api = window.electronAPI.mcp;

  // When backend is available, agents should use backend /mcp; stop local server once.
  if (backend.isAvailable) {
    if (stoppedForBackend) return;
    try {
      await api.stop();
      if (epoch !== bridgeEpoch) return;
      stoppedForBackend = true;
      serverRunning = false;
      setRuntimeState({ status: 'stopped', error: null, url: null });
    } catch (err) {
      logger.warn('mcp.bridge', 'Failed to stop local MCP (backend mode)', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  stoppedForBackend = false;

  const state = useAppStore.getState();
  const { mcpConfig } = state;
  const host = normalizeMcpHost(mcpConfig.host);
  const redactSensitive = mcpConfig.redactSensitive !== false;
  const optionalRedact =
    typeof mcpConfig.redactSensitive === 'boolean'
      ? { redactSensitive: mcpConfig.redactSensitive }
      : {};
  const configSignature = JSON.stringify([
    !!mcpConfig.enabled,
    host,
    mcpConfig.port,
    mcpConfig.token,
    redactSensitive,
  ]);
  const hostPort = `${host}:${mcpConfig.port}`;

  try {
    if (!mcpConfig.enabled) {
      if (configSignature !== lastConfigSignature) {
        await api.setConfig({
          enabled: false,
          host,
          port: mcpConfig.port,
          token: mcpConfig.token,
          ...optionalRedact,
        });
        if (epoch !== bridgeEpoch) return;
        lastConfigSignature = configSignature;
        lastConfigHostPort = hostPort;
        serverRunning = false;
      }
      setRuntimeState({ status: 'stopped', error: null, url: null });
      return;
    }

    if (configSignature !== lastConfigSignature) {
      const addressChanged = lastConfigHostPort !== null && hostPort !== lastConfigHostPort;
      await api.setConfig({
        enabled: true,
        host,
        port: mcpConfig.port,
        token: mcpConfig.token,
        ...optionalRedact,
      });
      if (epoch !== bridgeEpoch) return;
      lastConfigSignature = configSignature;
      lastConfigHostPort = hostPort;
      if (addressChanged) {
        serverRunning = false;
      }
    }

    const nowIso = new Date().toISOString();
    const diffResult = snapshotTracker.diff(state, nowIso);
    if (diffResult.kind === 'noop') {
      diffResult.commit();
    } else if (diffResult.kind === 'full') {
      // Pass runtime secrets only over IPC to main (never logged / never disk-persisted by MCP)
      await api.pushSnapshot(diffResult.snapshot);
      if (epoch !== bridgeEpoch) return;
      diffResult.commit();
    } else if (typeof api.patchSnapshot === 'function') {
      const patchRes = await api.patchSnapshot(diffResult.patch);
      if (epoch !== bridgeEpoch) return;
      if (patchRes && patchRes.success) {
        diffResult.commit();
      } else {
        // Main snapshot is missing or out-of-sync: fall back to a full push.
        snapshotTracker.reset();
        const fullDiff = snapshotTracker.diff(state, nowIso);
        if (fullDiff.kind === 'full') {
          await api.pushSnapshot(fullDiff.snapshot);
          if (epoch !== bridgeEpoch) return;
          fullDiff.commit();
        }
      }
    } else {
      // Fallback when preload/test mock only implements full pushSnapshot.
      const fullSnapshot = snapshotTracker.buildFullAndCommit(state, nowIso);
      await api.pushSnapshot(fullSnapshot);
      if (epoch !== bridgeEpoch) return;
    }

    if (!serverRunning) {
      setRuntimeState({ status: 'starting', error: null, url: null });
      const startResult = await api.start();
      if (epoch !== bridgeEpoch) return;
      if (startResult && startResult.success === false) {
        serverRunning = false;
        const errorMessage = startResult.error || 'Failed to start local MCP server';
        setRuntimeState({ status: 'error', error: errorMessage, url: null });
        logger.warn('mcp.bridge', 'MCP start returned failure', {
          error: startResult.error,
        });
      } else {
        serverRunning = true;
        setRuntimeState({
          status: 'running',
          error: null,
          url: startResult?.url ?? `http://${host}:${mcpConfig.port}/mcp`,
        });
      }
    }
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    serverRunning = false;
    setRuntimeState({ status: 'error', error: errorMessage, url: null });
    logger.warn('mcp.bridge', 'Electron MCP lifecycle failed', {
      error: errorMessage,
    });
  }
}

function schedulePush(): void {
  const epoch = bridgeEpoch;
  clearDebounce();
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void enqueue(() => pushLifecycle(epoch));
  }, 300);
}

/**
 * Subscribe once for the app session. Safe to call repeatedly.
 * Prefer calling after backend.init() so backend.isAvailable is accurate.
 */
export function startMcpElectronBridge(): void {
  if (started || typeof window === 'undefined') return;
  if (!isElectron() || !window.electronAPI?.mcp) return;
  started = true;

  // Initial sync
  schedulePush();

  unsub = useAppStore.subscribe((state, prev) => {
    if (backend.isAvailable) return;
    const cfgChanged =
      state.mcpConfig.enabled !== prev.mcpConfig.enabled ||
      state.mcpConfig.host !== prev.mcpConfig.host ||
      state.mcpConfig.port !== prev.mcpConfig.port ||
      state.mcpConfig.token !== prev.mcpConfig.token ||
      state.mcpConfig.redactSensitive !== prev.mcpConfig.redactSensitive;
    if (!state.mcpConfig.enabled && !cfgChanged) return;
    const dataChanged =
      state.repositories !== prev.repositories ||
      state.customCategories !== prev.customCategories ||
      state.releases !== prev.releases ||
      state.vectorSearchConfig !== prev.vectorSearchConfig ||
      state.embeddingConfigs !== prev.embeddingConfigs ||
      state.activeEmbeddingConfig !== prev.activeEmbeddingConfig;

    if (cfgChanged || dataChanged) {
      schedulePush();
    }
  });
}

export function stopMcpElectronBridge(): void {
  bridgeEpoch += 1;
  clearDebounce();
  if (unsub) {
    unsub();
    unsub = null;
  }
  resetSyncState();
  if (isElectron() && window.electronAPI?.mcp) {
    void enqueue(async () => {
      try {
        await window.electronAPI!.mcp!.stop();
      } catch {
        /* ignore */
      }
    });
  }
  started = false;
}

/** Re-evaluate local vs backend after backend.init completes. */
export function refreshMcpElectronBridge(): void {
  if (!started) {
    startMcpElectronBridge();
    return;
  }
  schedulePush();
}

/**
 * Flush any pending debounced update and run a lifecycle sync immediately,
 * resolving with the resulting local MCP runtime state.
 */
export async function syncMcpElectronBridgeNow(): Promise<McpRuntimeState> {
  if (!isElectron() || !window.electronAPI?.mcp) {
    return runtimeState;
  }
  clearDebounce();
  const epoch = bridgeEpoch;
  await enqueue(() => pushLifecycle(epoch));
  return runtimeState;
}

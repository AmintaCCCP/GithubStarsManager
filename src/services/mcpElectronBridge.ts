/**
 * Long-lived Electron MCP lifecycle bridge.
 * Keeps local MCP start/stop + data snapshots in sync for the whole app session,
 * not only while the MCP settings panel is mounted.
 */
import { useAppStore } from '../store/useAppStore';
import { normalizeMcpHost } from '../utils/mcpHost';
import { isElectron } from './electronProxy';
import { backend } from './backendAdapter';
import { logger } from './logger';
import { buildMcpDataSnapshot, computeMcpSnapshotFingerprint } from './mcpSnapshot';

let started = false;
let unsub: (() => void) | null = null;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
/** Serialize setConfig → pushSnapshot → start/stop so concurrent store updates don't race. */
let chain: Promise<void> = Promise.resolve();
let lastConfigSignature: string | null = null;
let lastConfigHostPort: string | null = null;
let lastSnapshotFingerprint: string | null = null;
let serverRunning = false;
let stoppedForBackend = false;
let bridgeEpoch = 0;

function resetSyncState(): void {
  lastConfigSignature = null;
  lastConfigHostPort = null;
  lastSnapshotFingerprint = null;
  serverRunning = false;
  stoppedForBackend = false;
}

function clearDebounce(): void {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
}

function enqueue(task: () => Promise<void>): void {
  chain = chain.then(task).catch((err) => {
    logger.warn('mcp.bridge', 'Electron MCP lifecycle step failed', {
      error: err instanceof Error ? err.message : String(err),
    });
  });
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
  const configSignature = JSON.stringify([
    !!mcpConfig.enabled,
    host,
    mcpConfig.port,
    mcpConfig.token,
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
        });
        if (epoch !== bridgeEpoch) return;
        lastConfigSignature = configSignature;
        lastConfigHostPort = hostPort;
        serverRunning = false;
      }
      return;
    }

    if (configSignature !== lastConfigSignature) {
      const addressChanged = lastConfigHostPort !== null && hostPort !== lastConfigHostPort;
      await api.setConfig({
        enabled: true,
        host,
        port: mcpConfig.port,
        token: mcpConfig.token,
      });
      if (epoch !== bridgeEpoch) return;
      lastConfigSignature = configSignature;
      lastConfigHostPort = hostPort;
      if (addressChanged) {
        serverRunning = false;
      }
    }

    const snapshot = buildMcpDataSnapshot(state, new Date().toISOString());
    const fingerprint = computeMcpSnapshotFingerprint(snapshot);
    if (fingerprint !== lastSnapshotFingerprint) {
      // Pass runtime secrets only over IPC to main (never logged / never disk-persisted by MCP)
      await api.pushSnapshot(snapshot);
      if (epoch !== bridgeEpoch) return;
      lastSnapshotFingerprint = fingerprint;
    }

    if (!serverRunning) {
      const startResult = await api.start();
      if (epoch !== bridgeEpoch) return;
      if (startResult && startResult.success === false) {
        serverRunning = false;
        logger.warn('mcp.bridge', 'MCP start returned failure', {
          error: startResult.error,
        });
      } else {
        serverRunning = true;
      }
    }
  } catch (err) {
    logger.warn('mcp.bridge', 'Electron MCP lifecycle failed', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

function schedulePush(): void {
  const epoch = bridgeEpoch;
  clearDebounce();
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    enqueue(() => pushLifecycle(epoch));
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
      state.mcpConfig.token !== prev.mcpConfig.token;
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
    enqueue(async () => {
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

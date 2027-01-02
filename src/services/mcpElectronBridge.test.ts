import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  Category,
  EmbeddingConfig,
  McpServiceConfig,
  Release,
  Repository,
  VectorSearchConfig,
} from '../types';
import type { McpElectronAPI } from './electronProxy';

type BridgeStoreState = {
  mcpConfig: McpServiceConfig;
  repositories: Repository[];
  customCategories: Category[];
  releases: Release[];
  vectorSearchConfig: VectorSearchConfig;
  embeddingConfigs: EmbeddingConfig[];
  activeEmbeddingConfig: string | null;
};

const mocks = vi.hoisted(() => {
  let state: BridgeStoreState;
  const storeListeners = new Set<(next: BridgeStoreState, prev: BridgeStoreState) => void>();
  const backend = { isAvailable: false };

  return {
    backend,
    setState(partial: Partial<BridgeStoreState>) {
      const prev = state;
      state = { ...state, ...partial };
      for (const listener of storeListeners) listener(state, prev);
    },
    resetState(initial: BridgeStoreState) {
      state = initial;
      storeListeners.clear();
    },
    useAppStore: {
      getState: () => state,
      subscribe: (listener: (next: BridgeStoreState, prev: BridgeStoreState) => void) => {
        storeListeners.add(listener);
        return () => storeListeners.delete(listener);
      },
    },
  };
});

vi.mock('../store/useAppStore', () => ({ useAppStore: mocks.useAppStore }));
vi.mock('./backendAdapter', () => ({ backend: mocks.backend }));
vi.mock('./logger', () => ({ logger: { warn: vi.fn() } }));

import {
  getMcpRuntimeState,
  refreshMcpElectronBridge,
  startMcpElectronBridge,
  stopMcpElectronBridge,
  subscribeMcpRuntimeState,
  syncMcpElectronBridgeNow,
} from './mcpElectronBridge';

function makeRepo(id: number, overrides: Partial<Repository> = {}): Repository {
  return {
    id,
    name: `repo-${id}`,
    full_name: `acme/repo-${id}`,
    description: 'Example repository',
    html_url: `https://github.com/acme/repo-${id}`,
    stargazers_count: 10,
    forks_count: 1,
    forks: 1,
    language: 'TypeScript',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-02T00:00:00.000Z',
    pushed_at: '2026-01-03T00:00:00.000Z',
    owner: { login: 'acme', avatar_url: 'https://avatars.githubusercontent.com/u/1' },
    topics: ['mcp'],
    ...overrides,
  };
}

function makeRelease(id: number, overrides: Partial<Release> = {}): Release {
  return {
    id,
    tag_name: `v1.0.${id}`,
    name: `Release ${id}`,
    body: 'Long release notes '.repeat(100),
    published_at: '2026-02-01T00:00:00.000Z',
    html_url: `https://github.com/acme/repo-1/releases/tag/v1.0.${id}`,
    prerelease: false,
    assets: [],
    repository: { id: 1, full_name: 'acme/repo-1', name: 'repo-1' },
    is_read: false,
    updated_asset_ids: [],
    ...overrides,
  };
}

function makeInitialState(overrides: Partial<BridgeStoreState> = {}): BridgeStoreState {
  return {
    mcpConfig: {
      enabled: false,
      host: '127.0.0.1',
      port: 3927,
      token: '',
    },
    repositories: [makeRepo(1)],
    customCategories: [],
    releases: [makeRelease(10)],
    vectorSearchConfig: {
      enabled: false,
      workerUrl: '',
      authToken: '',
      embeddingConfigId: '',
      indexMode: 'description',
      readmeMaxChars: 6000,
    },
    embeddingConfigs: [],
    activeEmbeddingConfig: null,
    ...overrides,
  };
}

async function flushBridge(): Promise<void> {
  await vi.advanceTimersByTimeAsync(350);
  await Promise.resolve();
  await Promise.resolve();
}

describe('mcpElectronBridge', () => {
  const originalElectronAPI = window.electronAPI;
  let mcpApi: {
    setConfig: ReturnType<typeof vi.fn>;
    pushSnapshot: ReturnType<typeof vi.fn>;
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    mocks.backend.isAvailable = false;
    mocks.resetState(makeInitialState());
    mcpApi = {
      setConfig: vi.fn().mockResolvedValue({ success: true }),
      pushSnapshot: vi.fn().mockResolvedValue({ success: true }),
      start: vi.fn().mockResolvedValue({ success: true, url: 'http://127.0.0.1:3927/mcp' }),
      stop: vi.fn().mockResolvedValue({ success: true }),
    };
    window.electronAPI = {
      setProxy: vi.fn(),
      testProxy: vi.fn(),
      mcp: mcpApi as unknown as McpElectronAPI,
    };
  });

  afterEach(async () => {
    stopMcpElectronBridge();
    await flushBridge();
    window.electronAPI = originalElectronAPI;
    vi.useRealTimers();
  });

  it('emits zero IPC calls on store edits when local MCP is disabled', async () => {
    startMcpElectronBridge();
    await flushBridge();

    expect(mcpApi.setConfig).toHaveBeenCalledTimes(1);
    expect(mcpApi.setConfig).toHaveBeenCalledWith({
      enabled: false,
      host: '127.0.0.1',
      port: 3927,
      token: '',
    });
    expect(mcpApi.stop).not.toHaveBeenCalled();
    expect(mcpApi.pushSnapshot).not.toHaveBeenCalled();
    expect(mcpApi.start).not.toHaveBeenCalled();

    mcpApi.setConfig.mockClear();

    // Mutate repositories, releases, categories, and vector config while disabled.
    mocks.setState({ repositories: [makeRepo(1), makeRepo(2)] });
    mocks.setState({ releases: [makeRelease(10, { is_read: true })] });
    mocks.setState({
      customCategories: [{ id: 'cat-1', name: 'Tools', icon: 'Wrench', keywords: [] }],
    });
    refreshMcpElectronBridge();
    await flushBridge();

    expect(mcpApi.setConfig).not.toHaveBeenCalled();
    expect(mcpApi.pushSnapshot).not.toHaveBeenCalled();
    expect(mcpApi.start).not.toHaveBeenCalled();
    expect(mcpApi.stop).not.toHaveBeenCalled();
  });

  it('stops local MCP once when switching to backend mode and emits zero IPC calls on edits', async () => {
    mocks.resetState(
      makeInitialState({
        mcpConfig: { enabled: true, host: '127.0.0.1', port: 3927, token: 'secret' },
      }),
    );
    startMcpElectronBridge();
    await flushBridge();

    expect(mcpApi.start).toHaveBeenCalledTimes(1);
    expect(mcpApi.stop).not.toHaveBeenCalled();

    // Switch to backend mode and refresh twice.
    mocks.backend.isAvailable = true;
    refreshMcpElectronBridge();
    await flushBridge();
    expect(mcpApi.stop).toHaveBeenCalledTimes(1);

    refreshMcpElectronBridge();
    mocks.setState({ repositories: [makeRepo(1), makeRepo(2)] });
    mocks.setState({ releases: [makeRelease(10, { is_read: true })] });
    await flushBridge();

    expect(mcpApi.stop).toHaveBeenCalledTimes(1);
    expect(mcpApi.setConfig).toHaveBeenCalledTimes(1);
    expect(mcpApi.pushSnapshot).toHaveBeenCalledTimes(1);
    expect(mcpApi.start).toHaveBeenCalledTimes(1);
  });

  it('deduplicates active mode IPC calls on read-state toggles, data edits, and config changes', async () => {
    mocks.resetState(
      makeInitialState({
        mcpConfig: { enabled: true, host: '127.0.0.1', port: 3927, token: 'tok-1' },
      }),
    );
    startMcpElectronBridge();
    await flushBridge();

    expect(mcpApi.setConfig).toHaveBeenCalledTimes(1);
    expect(mcpApi.pushSnapshot).toHaveBeenCalledTimes(1);
    expect(mcpApi.start).toHaveBeenCalledTimes(1);

    // Verify slimmed release payload (bounded body, no is_read/updated_asset_ids).
    const pushedSnapshot = mcpApi.pushSnapshot.mock.calls[0][0];
    expect((pushedSnapshot.releases[0].body ?? '').length).toBeLessThanOrEqual(8001);
    expect('is_read' in pushedSnapshot.releases[0]).toBe(false);
    expect('updated_asset_ids' in pushedSnapshot.releases[0]).toBe(false);
    expect(pushedSnapshot.releases[0].repo_id).toBe(1);

    // Toggling is_read and updated_asset_ids should skip setConfig, pushSnapshot, and start.
    mocks.setState({
      releases: [makeRelease(10, { is_read: true, updated_asset_ids: [99] })],
    });
    await flushBridge();
    expect(mcpApi.setConfig).toHaveBeenCalledTimes(1);
    expect(mcpApi.pushSnapshot).toHaveBeenCalledTimes(1);
    expect(mcpApi.start).toHaveBeenCalledTimes(1);

    // Pure data edit (projected field changes) should call only pushSnapshot.
    mocks.setState({
      repositories: [makeRepo(1, { ai_summary: 'Updated summary' })],
    });
    await flushBridge();
    expect(mcpApi.setConfig).toHaveBeenCalledTimes(1);
    expect(mcpApi.pushSnapshot).toHaveBeenCalledTimes(2);
    expect(mcpApi.start).toHaveBeenCalledTimes(1);

    // Token-only change updates config without restarting or re-pushing snapshot.
    mocks.setState({
      mcpConfig: { enabled: true, host: '127.0.0.1', port: 3927, token: 'tok-2' },
    });
    await flushBridge();
    expect(mcpApi.setConfig).toHaveBeenCalledTimes(2);
    expect(mcpApi.pushSnapshot).toHaveBeenCalledTimes(2);
    expect(mcpApi.start).toHaveBeenCalledTimes(1);

    // Port change updates config and restarts server (main stops on address change).
    mocks.setState({
      mcpConfig: { enabled: true, host: '127.0.0.1', port: 3928, token: 'tok-2' },
    });
    await flushBridge();
    expect(mcpApi.setConfig).toHaveBeenCalledTimes(3);
    expect(mcpApi.pushSnapshot).toHaveBeenCalledTimes(2);
    expect(mcpApi.start).toHaveBeenCalledTimes(2);
  });

  it('retries start after failure and resets sync state on stopMcpElectronBridge', async () => {
    mcpApi.start
      .mockResolvedValueOnce({ success: false, error: 'EADDRINUSE' })
      .mockResolvedValue({ success: true, url: 'http://127.0.0.1:3927/mcp' });

    mocks.resetState(
      makeInitialState({
        mcpConfig: { enabled: true, host: '127.0.0.1', port: 3927, token: '' },
      }),
    );
    startMcpElectronBridge();
    await flushBridge();

    expect(mcpApi.start).toHaveBeenCalledTimes(1);

    // Next refresh should retry start without re-sending unchanged config or snapshot.
    refreshMcpElectronBridge();
    await flushBridge();
    expect(mcpApi.setConfig).toHaveBeenCalledTimes(1);
    expect(mcpApi.pushSnapshot).toHaveBeenCalledTimes(1);
    expect(mcpApi.start).toHaveBeenCalledTimes(2);

    // Stop resets cached sync state; re-starting performs a full sync again.
    stopMcpElectronBridge();
    await flushBridge();
    expect(mcpApi.stop).toHaveBeenCalledTimes(1);

    startMcpElectronBridge();
    await flushBridge();
    expect(mcpApi.setConfig).toHaveBeenCalledTimes(2);
    expect(mcpApi.pushSnapshot).toHaveBeenCalledTimes(2);
    expect(mcpApi.start).toHaveBeenCalledTimes(3);
  });

  it('discards in-flight pushLifecycle state after stopMcpElectronBridge so restart syncs fully', async () => {
    let resolveSnapshot!: (value: { success: boolean }) => void;
    const pendingSnapshot = new Promise<{ success: boolean }>((resolve) => {
      resolveSnapshot = resolve;
    });
    mcpApi.pushSnapshot.mockReturnValueOnce(pendingSnapshot);

    mocks.resetState(
      makeInitialState({
        mcpConfig: { enabled: true, host: '127.0.0.1', port: 3927, token: 'tok' },
      }),
    );
    startMcpElectronBridge();
    await vi.advanceTimersByTimeAsync(350);
    await Promise.resolve();
    await Promise.resolve();

    expect(mcpApi.setConfig).toHaveBeenCalledTimes(1);
    expect(mcpApi.pushSnapshot).toHaveBeenCalledTimes(1);
    expect(mcpApi.start).not.toHaveBeenCalled();

    // Stop while pushSnapshot is still in flight.
    stopMcpElectronBridge();
    resolveSnapshot({ success: true });
    await flushBridge();

    // Stale lifecycle must not start the server after stop; queued stop ran.
    expect(mcpApi.start).not.toHaveBeenCalled();
    expect(mcpApi.stop).toHaveBeenCalledTimes(1);

    // Re-starting must perform a full setConfig + pushSnapshot + start cycle.
    startMcpElectronBridge();
    await flushBridge();
    expect(mcpApi.setConfig).toHaveBeenCalledTimes(2);
    expect(mcpApi.pushSnapshot).toHaveBeenCalledTimes(2);
    expect(mcpApi.start).toHaveBeenCalledTimes(1);
  });

  it('uses incremental patchSnapshot for single-repo edits and falls back to pushSnapshot on needsFullSync', async () => {
    const patchSnapshot = vi
      .fn()
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: false, needsFullSync: true });
    (mcpApi as Record<string, unknown>).patchSnapshot = patchSnapshot;

    const repo1 = makeRepo(1);
    const repo2 = makeRepo(2);
    mocks.resetState(
      makeInitialState({
        mcpConfig: { enabled: true, host: '127.0.0.1', port: 3927, token: 'tok-patch' },
        repositories: [repo1, repo2],
      }),
    );

    startMcpElectronBridge();
    await flushBridge();

    // Initial sync uses full pushSnapshot
    expect(mcpApi.pushSnapshot).toHaveBeenCalledTimes(1);
    expect(patchSnapshot).not.toHaveBeenCalled();

    // Single repo edit uses incremental patchSnapshot with only the changed repo
    mocks.setState({
      repositories: [repo1, makeRepo(2, { ai_summary: 'Patched summary' })],
    });
    await flushBridge();

    expect(patchSnapshot).toHaveBeenCalledTimes(1);
    expect(patchSnapshot.mock.calls[0][0].upsertRepositories).toHaveLength(1);
    expect(patchSnapshot.mock.calls[0][0].upsertRepositories[0].id).toBe(2);
    expect(mcpApi.pushSnapshot).toHaveBeenCalledTimes(1);

    // When main returns { success: false, needsFullSync: true }, bridge falls back to full pushSnapshot
    mocks.setState({
      repositories: [makeRepo(1, { ai_summary: 'Needs full sync' }), repo2],
    });
    await flushBridge();

    expect(patchSnapshot).toHaveBeenCalledTimes(2);
    expect(mcpApi.pushSnapshot).toHaveBeenCalledTimes(2);
  });

  it('tracks real local runtime status transitions and supports immediate syncMcpElectronBridgeNow', async () => {
    const observedStatuses: string[] = [];
    const unsubscribe = subscribeMcpRuntimeState(() => {
      observedStatuses.push(getMcpRuntimeState().status);
    });

    try {
      mcpApi.start
        .mockResolvedValueOnce({ success: false, error: 'Port 3927 in use' })
        .mockResolvedValueOnce({ success: true, url: 'http://127.0.0.1:3927/mcp' });

      mocks.resetState(
        makeInitialState({
          mcpConfig: { enabled: true, host: '127.0.0.1', port: 3927, token: 'tok-rt' },
        }),
      );
      startMcpElectronBridge();

      const failedState = await syncMcpElectronBridgeNow();
      expect(failedState.status).toBe('error');
      expect(failedState.error).toBe('Port 3927 in use');
      expect(observedStatuses).toContain('starting');
      expect(observedStatuses).toContain('error');

      // Retry via syncMcpElectronBridgeNow transitions to running with url
      const runningState = await syncMcpElectronBridgeNow();
      expect(runningState.status).toBe('running');
      expect(runningState.url).toBe('http://127.0.0.1:3927/mcp');
      expect(runningState.error).toBeNull();
    } finally {
      unsubscribe();
    }
  });

  it('pushes updated config over IPC when mcpConfig.redactSensitive changes', async () => {
    mocks.resetState(
      makeInitialState({
        mcpConfig: {
          enabled: true,
          host: '127.0.0.1',
          port: 3927,
          token: 'tok-redact',
          redactSensitive: true,
        },
      }),
    );
    startMcpElectronBridge();
    await flushBridge();

    expect(mcpApi.setConfig).toHaveBeenCalledTimes(1);
    expect(mcpApi.setConfig).toHaveBeenLastCalledWith({
      enabled: true,
      host: '127.0.0.1',
      port: 3927,
      token: 'tok-redact',
      redactSensitive: true,
    });

    mocks.setState({
      mcpConfig: {
        enabled: true,
        host: '127.0.0.1',
        port: 3927,
        token: 'tok-redact',
        redactSensitive: false,
      },
    });
    await flushBridge();

    expect(mcpApi.setConfig).toHaveBeenCalledTimes(2);
    expect(mcpApi.setConfig).toHaveBeenLastCalledWith({
      enabled: true,
      host: '127.0.0.1',
      port: 3927,
      token: 'tok-redact',
      redactSensitive: false,
    });
  });
});

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VectorSearchSettings } from './VectorSearchSettings';
import { useAppStore } from '../../store/useAppStore';
import type {
  EmbeddingTestResult,
  RemoteIndexSyncResult,
} from '../../features/settings/hooks/useVectorSearchActions';
import { resolveVectorIndexIdentity } from '../../constants/builtinOnnxModels';

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  confirm: vi.fn().mockResolvedValue(false),
  testEmbedding: vi.fn(),
  resetEmbeddingTest: vi.fn(),
  testWorker: vi.fn(),
  resetWorkerTest: vi.fn(),
  syncRemoteIndexState: vi.fn(),
  resetRemoteSyncResult: vi.fn(),
  syncingRemoteState: false,
  remoteSyncResult: null as RemoteIndexSyncResult | null,
  localVectorStatus: null as {
    vectorCount: number;
    dimensions: number;
    engine?: string;
    modelId?: string;
    totalVectorCount?: number;
    modelBreakdown?: Array<{ modelId: string; vectorCount: number; dimensions: number }>;
  } | null,
  refreshLocalVectorStatus: vi.fn(),
  clearLocalIndex: vi.fn().mockResolvedValue(0),
  downloadOnnxModel: vi.fn().mockResolvedValue({ ok: true }),
  cancelOnnxDownload: vi.fn().mockResolvedValue(undefined),
  deleteOnnxModel: vi.fn().mockResolvedValue({ ok: true, freedBytes: 1024 }),
  onnxDownloadProgress: {} as Record<
    string,
    {
      modelId: string;
      status: 'starting' | 'downloading' | 'verifying' | 'completed' | 'cancelled' | 'error';
      file?: string;
      downloadedBytes: number;
      totalBytes: number;
      error?: string;
    }
  >,
  rebuildIndex: vi.fn(),
  incrementalIndex: vi.fn(),
  abortIndexing: vi.fn(),
  findConflictingVectorProfile: vi.fn(),
  incrementalTargetCount: 3,
  testingEmbedding: false,
  embeddingTestResult: null as EmbeddingTestResult | null,
  onnxAvailable: false,
  onnxModels: [] as Array<{
    id: string;
    task: 'embedding' | 'rerank';
    downloaded: boolean;
    sizeBytes?: number;
  }>,
}));

vi.mock('../../store/useAppStore', async (importOriginal) => importOriginal());

vi.mock('../../hooks/useDialog', () => ({
  useDialog: () => ({
    toast: mocks.toast,
    confirm: mocks.confirm,
  }),
}));

vi.mock('../../features/settings/hooks/useVectorSearchActions', () => ({
  useVectorSearchActions: () => ({
    testingEmbedding: mocks.testingEmbedding,
    embeddingTestResult: mocks.embeddingTestResult,
    testingWorker: false,
    workerTestResult: null,
    syncingRemoteState: mocks.syncingRemoteState,
    remoteSyncResult: mocks.remoteSyncResult,
    localVectorStatus: mocks.localVectorStatus,
    refreshLocalVectorStatus: mocks.refreshLocalVectorStatus,
    clearLocalIndex: mocks.clearLocalIndex,
    downloadOnnxModel: mocks.downloadOnnxModel,
    cancelOnnxDownload: mocks.cancelOnnxDownload,
    deleteOnnxModel: mocks.deleteOnnxModel,
    onnxDownloadProgress: mocks.onnxDownloadProgress,
    incrementalTargetCount: mocks.incrementalTargetCount,
    unindexedRepoCount: mocks.incrementalTargetCount,
    testEmbedding: mocks.testEmbedding,
    resetEmbeddingTest: mocks.resetEmbeddingTest,
    testWorker: mocks.testWorker,
    resetWorkerTest: mocks.resetWorkerTest,
    syncRemoteIndexState: mocks.syncRemoteIndexState,
    resetRemoteSyncResult: mocks.resetRemoteSyncResult,
    rebuildIndex: mocks.rebuildIndex,
    incrementalIndex: mocks.incrementalIndex,
    abortIndexing: mocks.abortIndexing,
    onnxAvailable: mocks.onnxAvailable,
    onnxModels: mocks.onnxModels,
  }),
}));

vi.mock('../../services/profileStorage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/profileStorage')>();
  return {
    ...actual,
    findConflictingVectorProfile: (
      ...args: Parameters<typeof actual.findConflictingVectorProfile>
    ) => mocks.findConflictingVectorProfile(...args),
  };
});

const t = (key: string, params?: Record<string, unknown>) => {
  if (!params) return key;
  const suffix = Object.entries(params)
    .map(([k, v]) => `${k}=${String(v)}`)
    .join(',');
  return `${key}(${suffix})`;
};

const resetStore = (
  configured = false,
  overrides: {
    storageBackend?: 'local' | 'cloudflare';
    embeddingProvider?: 'builtin-onnx' | 'external-api';
  } = {
    storageBackend: 'cloudflare',
    embeddingProvider: 'external-api',
  },
) => {
  useAppStore.setState({
    embeddingConfigs: configured
      ? [
          {
            id: 'emb_saved',
            name: 'openai Embedding',
            apiType: 'openai',
            baseUrl: 'https://api.openai.com',
            apiKey: 'saved-key',
            model: 'text-embedding-3-small',
            dimensions: 1536,
            isActive: true,
          },
        ]
      : [],
    activeEmbeddingConfig: configured ? 'emb_saved' : null,
    vectorSearchConfig: {
      enabled: true,
      storageBackend: overrides.storageBackend,
      embeddingProvider: overrides.embeddingProvider,
      builtinModelId: 'bge-small-zh-v1.5',
      rerankEnabled: false,
      rerankModelId: 'ms-marco-MiniLM-L-6-v2',
      modelDownloadMirror: '',
      workerUrl: configured ? 'https://vector.example.workers.dev' : '',
      authToken: configured ? 'saved-token' : '',
      embeddingConfigId: configured ? 'emb_saved' : '',
      indexMode: 'readme',
      readmeMaxChars: 6000,
      batchSize: 32,
      embedConcurrency: 1,
      searchThreshold: 0.35,
      searchTopK: 30,
      enableHyDE: true,
      enableReranking: true,
    },
    vectorSearchStatus: undefined,
    vectorSearchStatusByIdentity: {},
    vectorIndexingState: {
      isIndexing: false,
      phase: null,
      phaseDone: 0,
      phaseTotal: 0,
      pausedForQuery: false,
      result: null,
    },
  });
};

describe('VectorSearchSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.testingEmbedding = false;
    mocks.embeddingTestResult = null;
    mocks.incrementalTargetCount = 3;
    mocks.onnxAvailable = false;
    mocks.onnxModels = [];
    mocks.onnxDownloadProgress = {};
    mocks.localVectorStatus = null;
    mocks.refreshLocalVectorStatus.mockReset();
    mocks.clearLocalIndex.mockReset().mockResolvedValue(0);
    mocks.downloadOnnxModel.mockReset().mockResolvedValue({ ok: true });
    mocks.cancelOnnxDownload.mockReset().mockResolvedValue(undefined);
    mocks.deleteOnnxModel.mockReset().mockResolvedValue({ ok: true, freedBytes: 1024 });
    mocks.findConflictingVectorProfile.mockReturnValue(null);
    mocks.testEmbedding.mockResolvedValue({ success: true, dimensions: 3072 });
    mocks.testWorker.mockResolvedValue({ success: true, vectorCount: 42, dimensions: 1536 });
    resetStore(false);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps Index Management at the top right after Enable Vector Search and before Embedding/Worker configuration', () => {
    render(<VectorSearchSettings t={t} />);

    const enableHeading = screen.getByText('vectorSearchSettings.vector-semantic-search');
    const indexHeading = screen.getByText('vectorSearchSettings.index-management');
    const embeddingHeading = screen.getByText('vectorSearchSettings.embedding-model-configuration');
    const workerHeading = screen.getByText('vectorSearchSettings.storage-backend-section');

    expect(
      enableHeading.compareDocumentPosition(indexHeading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      indexHeading.compareDocumentPosition(embeddingHeading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      indexHeading.compareDocumentPosition(workerHeading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      embeddingHeading.compareDocumentPosition(workerHeading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('disables Auto Detect when required fields are empty and allows Ollama without API key', async () => {
    const user = userEvent.setup();
    render(<VectorSearchSettings t={t} />);

    const autoDetectButton = screen.getByRole('button', {
      name: /vectorSearchSettings\.auto-detect/,
    });
    expect(autoDetectButton).toBeDisabled();

    await user.type(
      screen.getByLabelText('vectorSearchSettings.api-url'),
      'https://api.openai.com',
    );
    await user.type(
      screen.getByLabelText('vectorSearchSettings.model-name'),
      'text-embedding-3-large',
    );
    // Still disabled for OpenAI without API key
    expect(autoDetectButton).toBeDisabled();

    // Switching to Ollama enables Auto Detect without an API key
    await user.click(screen.getByRole('button', { name: 'vectorSearchSettings.api-type-ollama' }));
    expect(autoDetectButton).toBeEnabled();

    // Switching back to OpenAI disables it again until API key is entered
    await user.click(screen.getByRole('button', { name: 'vectorSearchSettings.api-type-openai' }));
    expect(autoDetectButton).toBeDisabled();

    await user.type(screen.getByLabelText('vectorSearchSettings.api-key'), 'test-api-key');
    expect(autoDetectButton).toBeEnabled();
  });

  it('probes live dimensions on Auto Detect, shows loading state, fills returned dimensions, and shows inline error on failure', async () => {
    const user = userEvent.setup();
    let resolveProbe!: (value: EmbeddingTestResult) => void;
    mocks.testEmbedding.mockImplementationOnce(
      () =>
        new Promise<EmbeddingTestResult>((resolve) => {
          resolveProbe = resolve;
        }),
    );

    render(<VectorSearchSettings t={t} />);
    await user.type(
      screen.getByLabelText('vectorSearchSettings.api-url'),
      'https://api.openai.com',
    );
    await user.type(screen.getByLabelText('vectorSearchSettings.api-key'), 'test-api-key');
    await user.type(
      screen.getByLabelText('vectorSearchSettings.model-name'),
      'text-embedding-3-large',
    );

    const autoDetectButton = screen.getByRole('button', {
      name: /vectorSearchSettings\.auto-detect/,
    });
    await user.click(autoDetectButton);

    expect(mocks.testEmbedding).toHaveBeenCalledWith({
      apiType: 'openai',
      baseUrl: 'https://api.openai.com',
      apiKey: 'test-api-key',
      model: 'text-embedding-3-large',
      dimensions: 1536,
    });
    // Loading state disables Auto Detect while probe is in flight
    expect(autoDetectButton).toBeDisabled();

    await act(async () => {
      resolveProbe({ success: true, dimensions: 3072 });
    });

    await waitFor(() => {
      expect(screen.getByLabelText('vectorSearchSettings.vector-dimensions')).toHaveValue(3072);
    });
    expect(
      screen.getByText(
        'vectorSearchSettings.detected-dimensions-hint(dimensions=3072,model=text-embedding-3-large)',
      ),
    ).toBeInTheDocument();

    // Failure renders an inline error alert and preserves existing dimension
    mocks.testEmbedding.mockResolvedValueOnce({
      success: false,
      dimensions: 0,
      error: 'Model not found',
    });
    await user.click(autoDetectButton);

    await waitFor(() => {
      expect(
        screen.getByText('vectorSearchSettings.connection-failed-detail(error=Model not found)'),
      ).toBeInTheDocument();
    });
    expect(screen.getByLabelText('vectorSearchSettings.vector-dimensions')).toHaveValue(3072);
  });

  it('lists every missing prerequisite when indexing is disabled and gates indexing on saved config plus !isDirty', async () => {
    const user = userEvent.setup({ delay: null });
    render(<VectorSearchSettings t={t} />);

    const rebuildBtn = screen.getByRole('button', {
      name: /vectorSearchSettings\.rebuild-vector-index/,
    });
    const incrementalBtn = screen.getByRole('button', {
      name: /vectorSearchSettings\.incremental-index/,
    });
    expect(rebuildBtn).toBeDisabled();
    expect(incrementalBtn).toBeDisabled();

    expect(screen.getByText('vectorSearchSettings.prereq-missing-api-url')).toBeInTheDocument();
    expect(screen.getByText('vectorSearchSettings.prereq-missing-model-name')).toBeInTheDocument();
    expect(screen.getByText('vectorSearchSettings.prereq-missing-api-key')).toBeInTheDocument();
    expect(screen.getByText('vectorSearchSettings.prereq-missing-worker-url')).toBeInTheDocument();
    expect(screen.getByText('vectorSearchSettings.prereq-missing-auth-token')).toBeInTheDocument();

    await user.type(
      screen.getByLabelText('vectorSearchSettings.api-url'),
      'https://api.openai.com',
    );
    await user.type(
      screen.getByLabelText('vectorSearchSettings.model-name'),
      'text-embedding-3-large',
    );
    await user.type(screen.getByLabelText('vectorSearchSettings.api-key'), 'test-api-key');
    await user.type(
      screen.getByLabelText('vectorSearchSettings.worker-url'),
      'https://vector.example.workers.dev',
    );
    await user.type(screen.getByLabelText('vectorSearchSettings.auth-token'), 'worker-secret');

    // All required fields are filled in draft, but still unsaved -> indexing stays disabled
    expect(rebuildBtn).toBeDisabled();
    expect(incrementalBtn).toBeDisabled();
    expect(
      screen.queryByText('vectorSearchSettings.prereq-missing-api-url'),
    ).not.toBeInTheDocument();
    expect(screen.getByText('vectorSearchSettings.prereq-unsaved-changes')).toBeInTheDocument();

    // Unified save bar shows unsaved indicator and Save Changes
    expect(screen.getByText('vectorSearchSettings.unsaved-changes')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'vectorSearchSettings.save-changes' }));

    await waitFor(() => {
      expect(rebuildBtn).toBeEnabled();
      expect(incrementalBtn).toBeEnabled();
    });
    expect(
      screen.queryByText('vectorSearchSettings.complete-setup-to-enable-indexing'),
    ).not.toBeInTheDocument();

    // Editing Worker URL again disables indexing and shows unsaved prerequisite until saved/discarded
    await user.type(screen.getByLabelText('vectorSearchSettings.worker-url'), '/v2');
    expect(rebuildBtn).toBeDisabled();
    expect(incrementalBtn).toBeDisabled();
    expect(screen.getByText('vectorSearchSettings.prereq-unsaved-changes')).toBeInTheDocument();

    // Discarding restores saved state and re-enables indexing
    await user.click(screen.getByRole('button', { name: 'vectorSearchSettings.discard-changes' }));
    expect(rebuildBtn).toBeEnabled();
    expect(incrementalBtn).toBeEnabled();
  }, 15_000);

  it('blocks saving and lists conflicting Worker URL in the prerequisite checklist', async () => {
    const user = userEvent.setup();
    resetStore(true);
    mocks.findConflictingVectorProfile.mockImplementation((url: string) =>
      url.includes('shared-worker') ? { id: 'p_other', login: 'other-user' } : null,
    );

    render(<VectorSearchSettings t={t} />);
    const workerInput = screen.getByLabelText('vectorSearchSettings.worker-url');
    await user.clear(workerInput);
    await user.type(workerInput, 'https://shared-worker.workers.dev');

    expect(
      screen.getByText('vectorSearchSettings.prereq-conflicting-worker-url(account=other-user)'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /vectorSearchSettings\.rebuild-vector-index/ }),
    ).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'vectorSearchSettings.save-changes' }));
    expect(
      screen.getByText('vectorSearchSettings.worker-url-conflict(account=other-user)'),
    ).toHaveAttribute('role', 'alert');
    expect(workerInput).toHaveAttribute('aria-invalid', 'true');
    expect(document.activeElement).toBe(workerInput);
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(useAppStore.getState().vectorSearchConfig.workerUrl).toBe(
      'https://vector.example.workers.dev',
    );

    await user.type(workerInput, '/unique');
    expect(
      screen.queryByText('vectorSearchSettings.worker-url-conflict(account=other-user)'),
    ).not.toBeInTheDocument();
    expect(workerInput).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('unifies saving into a single bar and persists embedding, worker, and search parameters together', async () => {
    const user = userEvent.setup();
    resetStore(true);
    render(<VectorSearchSettings t={t} />);

    // Split save buttons are gone
    expect(
      screen.queryByRole('button', { name: /vectorSearchSettings\.save-config/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /vectorSearchSettings\.save-index-config/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /vectorSearchSettings\.save-search-parameters/ }),
    ).not.toBeInTheDocument();

    const saveButton = screen.getByRole('button', { name: 'vectorSearchSettings.save-changes' });
    expect(saveButton).toBeDisabled();

    await user.clear(screen.getByLabelText('vectorSearchSettings.model-name'));
    await user.type(
      screen.getByLabelText('vectorSearchSettings.model-name'),
      'text-embedding-3-large',
    );
    await user.click(screen.getByRole('button', { name: /vectorSearchSettings\.description/ }));
    await user.click(
      screen.getByRole('switch', { name: 'vectorSearchSettings.hyde-query-preprocessing' }),
    );

    expect(saveButton).toBeEnabled();
    await user.click(saveButton);

    const state = useAppStore.getState();
    expect(state.embeddingConfigs[0].model).toBe('text-embedding-3-large');
    expect(state.vectorSearchConfig.indexMode).toBe('description');
    expect(state.vectorSearchConfig.enableHyDE).toBe(false);
    expect(saveButton).toBeDisabled();
  });

  it('clears pending save confirmation timer on unmount and on re-save', () => {
    vi.useFakeTimers();
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    resetStore(true);

    const { unmount } = render(<VectorSearchSettings t={t} />);
    const modelInput = screen.getByLabelText('vectorSearchSettings.model-name');

    fireEvent.change(modelInput, { target: { value: 'text-embedding-3-large' } });
    fireEvent.click(screen.getByRole('button', { name: 'vectorSearchSettings.save-changes' }));
    expect(screen.getByText('vectorSearchSettings.saved')).toBeInTheDocument();

    // Unmount immediately before the 2s confirmation timeout fires
    unmount();
    expect(clearTimeoutSpy).toHaveBeenCalled();

    // Advancing timers should not throw or trigger state updates
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    clearTimeoutSpy.mockRestore();
  });

  it('ignores an in-flight Auto Detect result once a probe input changes', async () => {
    const user = userEvent.setup();
    let resolveProbe!: (value: EmbeddingTestResult) => void;
    mocks.testEmbedding.mockImplementationOnce(
      () =>
        new Promise<EmbeddingTestResult>((resolve) => {
          resolveProbe = resolve;
        }),
    );

    render(<VectorSearchSettings t={t} />);
    await user.type(
      screen.getByLabelText('vectorSearchSettings.api-url'),
      'https://api.openai.com',
    );
    await user.type(screen.getByLabelText('vectorSearchSettings.api-key'), 'test-api-key');
    await user.type(
      screen.getByLabelText('vectorSearchSettings.model-name'),
      'text-embedding-3-large',
    );

    const autoDetectButton = screen.getByRole('button', {
      name: /vectorSearchSettings\.auto-detect/,
    });
    await user.click(autoDetectButton);
    expect(autoDetectButton).toBeDisabled();

    // The model changes while the probe is still in flight.
    await user.type(screen.getByLabelText('vectorSearchSettings.model-name'), '-v2');
    expect(mocks.resetEmbeddingTest).toHaveBeenCalled();
    // Invalidation must also release the loading gate so the new draft can be probed.
    expect(autoDetectButton).toBeEnabled();

    await act(async () => {
      resolveProbe({ success: true, dimensions: 3072 });
    });

    expect(screen.getByLabelText('vectorSearchSettings.vector-dimensions')).toHaveValue(1536);
    expect(
      screen.queryByText(/vectorSearchSettings\.detected-dimensions-hint/),
    ).not.toBeInTheDocument();
  });

  it('hides a previous connection result when provider inputs change', async () => {
    const user = userEvent.setup();
    resetStore(true);
    mocks.testEmbedding.mockResolvedValue({ success: true, dimensions: 3072 });
    mocks.embeddingTestResult = { success: true, dimensions: 3072 };
    render(<VectorSearchSettings t={t} />);

    await user.click(
      screen.getByRole('button', { name: /vectorSearchSettings\.test-embedding-connection/ }),
    );
    expect(
      screen.getByText('vectorSearchSettings.connection-successful-dimensions(dimensions=3072)'),
    ).toBeInTheDocument();

    await user.type(screen.getByLabelText('vectorSearchSettings.api-url'), '/v2');
    expect(
      screen.queryByText('vectorSearchSettings.connection-successful-dimensions(dimensions=3072)'),
    ).not.toBeInTheDocument();
  });

  it('renders Index Content once as an h2 and links the mode group via aria-labelledby', () => {
    render(<VectorSearchSettings t={t} />);

    const headings = screen.getAllByRole('heading', {
      name: 'vectorSearchSettings.index-content',
    });
    expect(headings).toHaveLength(1);
    expect(headings[0].tagName).toBe('H2');
    expect(headings[0]).toHaveAttribute('id', 'embedding-index-content-label');

    const group = screen.getByRole('group', { name: 'vectorSearchSettings.index-content' });
    expect(group).toHaveAttribute('aria-labelledby', 'embedding-index-content-label');
  });

  it('includes the top Enable Vector Search switch in form draft/save/discard', async () => {
    const user = userEvent.setup();
    resetStore(true);
    render(<VectorSearchSettings t={t} />);

    const enableSwitch = screen.getByRole('switch', {
      name: 'vectorSearchSettings.enable-vector-search',
    });
    expect(enableSwitch).toBeChecked();
    expect(useAppStore.getState().vectorSearchConfig.enabled).toBe(true);

    // Toggling updates draft only, marks dirty, does not mutate store yet
    await user.click(enableSwitch);
    expect(enableSwitch).not.toBeChecked();
    expect(useAppStore.getState().vectorSearchConfig.enabled).toBe(true);
    expect(screen.getByText('vectorSearchSettings.unsaved-changes')).toBeInTheDocument();

    // Discard reverts the switch
    await user.click(screen.getByRole('button', { name: 'vectorSearchSettings.discard-changes' }));
    expect(enableSwitch).toBeChecked();

    // Toggle again and save persists it
    await user.click(enableSwitch);
    await user.click(screen.getByRole('button', { name: 'vectorSearchSettings.save-changes' }));
    expect(useAppStore.getState().vectorSearchConfig.enabled).toBe(false);
  });

  it('keeps draft Worker test isolated from global status until Save Changes', async () => {
    const user = userEvent.setup();
    resetStore(true);
    mocks.testWorker.mockResolvedValue({ success: true, vectorCount: 99, dimensions: 1536 });
    render(<VectorSearchSettings t={t} />);

    const workerInput = screen.getByLabelText('vectorSearchSettings.worker-url');
    await user.clear(workerInput);
    await user.type(workerInput, 'https://draft-worker.workers.dev');

    const testWorkerButton = screen.getByRole('button', {
      name: /vectorSearchSettings\.test-worker-connection/,
    });
    await user.click(testWorkerButton);

    await waitFor(() => expect(mocks.testWorker).toHaveBeenCalled());
    // Global status is NOT updated before Save
    expect(useAppStore.getState().vectorSearchStatus).toBeUndefined();

    // Saving syncs the verified draft connection status
    await user.click(screen.getByRole('button', { name: 'vectorSearchSettings.save-changes' }));
    expect(useAppStore.getState().vectorSearchStatus).toMatchObject({
      connected: true,
      vectorCount: 99,
      dimensions: 1536,
      backend: 'cloudflare',
    });
  });

  it('pre-validates Test Embedding and Test Worker buttons consistently', async () => {
    const user = userEvent.setup();
    render(<VectorSearchSettings t={t} />);

    const testEmbeddingBtn = screen.getByRole('button', {
      name: /vectorSearchSettings\.test-embedding-connection/,
    });
    const testWorkerBtn = screen.getByRole('button', {
      name: /vectorSearchSettings\.test-worker-connection/,
    });

    // Both start disabled when required fields are missing
    expect(testEmbeddingBtn).toBeDisabled();
    expect(testWorkerBtn).toBeDisabled();

    await user.type(
      screen.getByLabelText('vectorSearchSettings.api-url'),
      'https://api.openai.com',
    );
    await user.type(
      screen.getByLabelText('vectorSearchSettings.model-name'),
      'text-embedding-3-small',
    );
    // Still disabled without API key for OpenAI
    expect(testEmbeddingBtn).toBeDisabled();

    await user.type(screen.getByLabelText('vectorSearchSettings.api-key'), 'sk-test');
    expect(testEmbeddingBtn).toBeEnabled();

    await user.type(
      screen.getByLabelText('vectorSearchSettings.worker-url'),
      'https://worker.example.workers.dev',
    );
    // Still disabled without auth token
    expect(testWorkerBtn).toBeDisabled();

    await user.type(screen.getByLabelText('vectorSearchSettings.auth-token'), 'secret');
    expect(testWorkerBtn).toBeEnabled();
  });

  it('renders partial indexing failure with warning styling instead of default', () => {
    resetStore(true);
    useAppStore.setState({
      vectorIndexingState: {
        isIndexing: false,
        phase: null,
        phaseDone: 0,
        phaseTotal: 0,
        result: { indexed: 5, skipped: 1, errors: 2, error: '2 repos failed' },
      },
    });
    render(<VectorSearchSettings t={t} />);

    const alert = screen.getByRole('alert');
    expect(alert.className).toContain('bg-warning-tint');
  });

  it('preserves lastSyncAt when saving after testing the unchanged Worker connection', async () => {
    const user = userEvent.setup();
    resetStore(true);
    useAppStore.setState({
      vectorSearchStatus: {
        connected: true,
        vectorCount: 10,
        dimensions: 1536,
        lastSyncAt: '2026-08-20T12:00:00.000Z',
      },
    });
    mocks.testWorker.mockResolvedValue({ success: true, vectorCount: 42, dimensions: 1536 });
    render(<VectorSearchSettings t={t} />);

    await user.click(
      screen.getByRole('button', { name: /vectorSearchSettings\.test-worker-connection/ }),
    );
    await waitFor(() => expect(mocks.testWorker).toHaveBeenCalled());

    // Change a non-Worker field so Save is enabled while workerUrl/authToken remain unchanged
    await user.click(
      screen.getByRole('switch', { name: 'vectorSearchSettings.enable-vector-search' }),
    );
    await user.click(screen.getByRole('button', { name: 'vectorSearchSettings.save-changes' }));
    expect(useAppStore.getState().vectorSearchStatus).toMatchObject({
      connected: true,
      vectorCount: 42,
      dimensions: 1536,
      lastSyncAt: '2026-08-20T12:00:00.000Z',
      backend: 'cloudflare',
    });
  });

  it('enforces strict conditional visibility between Local+ONNX and Cloudflare+External API and preserves values losslessly', async () => {
    const user = userEvent.setup();
    resetStore(false, { storageBackend: 'local', embeddingProvider: 'builtin-onnx' });
    render(<VectorSearchSettings t={t} />);

    // Local + Built-in ONNX mode: shows ONNX models & Local storage; hides Cloudflare & External API
    expect(screen.getByText('vectorSearchSettings.builtin-embedding-models')).toBeInTheDocument();
    expect(screen.getByText('vectorSearchSettings.local-storage-details')).toBeInTheDocument();
    expect(screen.queryByLabelText('vectorSearchSettings.api-url')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('vectorSearchSettings.worker-url')).not.toBeInTheDocument();
    expect(screen.queryByText('vectorSearchSettings.deploy-guide')).not.toBeInTheDocument();
    expect(screen.queryByText('vectorSearchSettings.delete-index')).not.toBeInTheDocument();

    // Switch to External API and enter values
    await user.click(
      screen.getByRole('button', { name: /vectorSearchSettings\.provider-external-api/ }),
    );
    expect(screen.getByLabelText('vectorSearchSettings.api-url')).toBeInTheDocument();
    expect(
      screen.queryByText('vectorSearchSettings.builtin-embedding-models'),
    ).not.toBeInTheDocument();
    await user.type(
      screen.getByLabelText('vectorSearchSettings.api-url'),
      'http://localhost:11434',
    );

    // Switch to Cloudflare and enter Worker URL
    await user.click(
      screen.getByRole('button', { name: /vectorSearchSettings\.storage-backend-cloudflare/ }),
    );
    expect(screen.getByLabelText('vectorSearchSettings.worker-url')).toBeInTheDocument();
    expect(screen.getByText('vectorSearchSettings.delete-index')).toBeInTheDocument();
    expect(
      screen.queryByText('vectorSearchSettings.local-storage-details'),
    ).not.toBeInTheDocument();
    await user.type(
      screen.getByLabelText('vectorSearchSettings.worker-url'),
      'https://my-worker.workers.dev',
    );

    // Switch back to Built-in ONNX & Local, then back again — form fields remain intact!
    await user.click(
      screen.getByRole('button', { name: /vectorSearchSettings\.provider-builtin-onnx/ }),
    );
    await user.click(
      screen.getByRole('button', { name: /vectorSearchSettings\.storage-backend-local/ }),
    );
    await user.click(
      screen.getByRole('button', { name: /vectorSearchSettings\.provider-external-api/ }),
    );
    await user.click(
      screen.getByRole('button', { name: /vectorSearchSettings\.storage-backend-cloudflare/ }),
    );
    expect(screen.getByLabelText('vectorSearchSettings.api-url')).toHaveValue(
      'http://localhost:11434',
    );
    expect(screen.getByLabelText('vectorSearchSettings.worker-url')).toHaveValue(
      'https://my-worker.workers.dev',
    );
  });

  it('shows paused-for-foreground-search indicator during preempted indexing and shows dimension mismatch warning only for embedding changes', async () => {
    const user = userEvent.setup();
    resetStore(false, { storageBackend: 'local', embeddingProvider: 'builtin-onnx' });
    useAppStore.setState({
      vectorSearchStatus: {
        connected: true,
        vectorCount: 120,
        dimensions: 512,
        backend: 'local',
      },
      vectorIndexingState: {
        isIndexing: true,
        phase: 'embedding',
        phaseDone: 40,
        phaseTotal: 120,
        pausedForQuery: true,
        result: null,
      },
    });
    render(<VectorSearchSettings t={t} />);

    // Paused for foreground search badge is visible
    expect(
      screen.getAllByText('vectorSearchSettings.paused-for-foreground-search').length,
    ).toBeGreaterThan(0);

    // 512d model matches 512d index -> no mismatch warning
    expect(
      screen.queryByText('vectorSearchSettings.dimension-mismatch-title'),
    ).not.toBeInTheDocument();

    // Toggling Rerank does NOT trigger dimension mismatch
    await user.click(
      screen.getByRole('switch', { name: 'vectorSearchSettings.enable-local-onnx-rerank' }),
    );
    expect(
      screen.queryByText('vectorSearchSettings.dimension-mismatch-title'),
    ).not.toBeInTheDocument();

    // Switching Embedding model to unindexed 384d (bge-small-en-v1.5) must NOT inherit the 512d
    // status of bge-small-zh-v1.5 or trigger a false dimension mismatch warning.
    await user.click(screen.getByRole('radio', { name: /BGE-Small-EN v1\.5/ }));
    expect(
      screen.queryByText('vectorSearchSettings.dimension-mismatch-title'),
    ).not.toBeInTheDocument();

    // When the target model's own index has mismatched dimensions, show the mismatch warning.
    const enIdentity = resolveVectorIndexIdentity({
      ...useAppStore.getState().vectorSearchConfig,
      storageBackend: 'local',
      embeddingProvider: 'builtin-onnx',
      builtinModelId: 'bge-small-en-v1.5',
    });
    act(() => {
      useAppStore.getState().setVectorSearchStatus(
        {
          connected: true,
          vectorCount: 30,
          dimensions: 512,
          backend: 'local',
          modelId: 'bge-small-en-v1.5',
        },
        enIdentity,
      );
    });
    expect(screen.getByText('vectorSearchSettings.dimension-mismatch-title')).toBeInTheDocument();
  });

  it('disables indexing and displays prereq-onnx-desktop-required in Web mode for local + builtin-onnx', () => {
    mocks.onnxAvailable = false;
    mocks.onnxModels = [];
    resetStore(false, { storageBackend: 'local', embeddingProvider: 'builtin-onnx' });
    render(<VectorSearchSettings t={t} />);

    const rebuildBtn = screen.getByRole('button', {
      name: /vectorSearchSettings\.rebuild-vector-index/,
    });
    const incrementalBtn = screen.getByRole('button', {
      name: /vectorSearchSettings\.incremental-index/,
    });

    expect(rebuildBtn).toBeDisabled();
    expect(incrementalBtn).toBeDisabled();
    expect(
      screen.getByText('vectorSearchSettings.prereq-onnx-desktop-required'),
    ).toBeInTheDocument();

    // Status card embedding model row should show warning icon rather than green checkmark
    const modelRow = screen.getByText('vectorSearchSettings.embedding-model').closest('.min-h-14');
    expect(modelRow?.querySelector('.text-status-green')).toBeNull();
    expect(modelRow?.querySelector('.text-warning')).not.toBeNull();
  });

  it('updates indexing availability and status card model icon based on ONNX download state in Desktop mode', () => {
    mocks.onnxAvailable = true;
    mocks.onnxModels = [{ id: 'bge-small-zh-v1.5', task: 'embedding', downloaded: false }];
    resetStore(false, { storageBackend: 'local', embeddingProvider: 'builtin-onnx' });
    const { rerender } = render(<VectorSearchSettings t={t} />);

    const rebuildBtn = screen.getByRole('button', {
      name: /vectorSearchSettings\.rebuild-vector-index/,
    });
    const incrementalBtn = screen.getByRole('button', {
      name: /vectorSearchSettings\.incremental-index/,
    });
    expect(rebuildBtn).toBeDisabled();
    expect(incrementalBtn).toBeDisabled();
    expect(
      screen.getByText(/vectorSearchSettings\.prereq-download-builtin-model/),
    ).toBeInTheDocument();

    let modelRow = screen.getByText('vectorSearchSettings.embedding-model').closest('.min-h-14');
    expect(modelRow?.querySelector('.text-status-green')).toBeNull();
    expect(modelRow?.querySelector('.text-warning')).not.toBeNull();

    mocks.onnxModels = [{ id: 'bge-small-zh-v1.5', task: 'embedding', downloaded: true }];
    rerender(<VectorSearchSettings t={t} />);

    expect(rebuildBtn).toBeEnabled();
    expect(incrementalBtn).toBeEnabled();
    modelRow = screen.getByText('vectorSearchSettings.embedding-model').closest('.min-h-14');
    expect(modelRow?.querySelector('.text-status-green')).not.toBeNull();
    expect(modelRow?.querySelector('.text-warning')).toBeNull();
  });

  it('does not leak cloudflare status counts into local mode when saving', async () => {
    const user = userEvent.setup();
    resetStore(false, { storageBackend: 'local', embeddingProvider: 'builtin-onnx' });
    useAppStore.setState({
      vectorSearchStatus: {
        connected: true,
        vectorCount: 77,
        dimensions: 1536,
        backend: 'cloudflare',
        lastSyncAt: '2026-08-20T12:00:00.000Z',
      },
    });
    render(<VectorSearchSettings t={t} />);

    await user.click(
      screen.getByRole('switch', { name: 'vectorSearchSettings.enable-vector-search' }),
    );
    await user.click(screen.getByRole('button', { name: 'vectorSearchSettings.save-changes' }));

    expect(useAppStore.getState().vectorSearchStatus).toMatchObject({
      connected: true,
      vectorCount: 0,
      dimensions: 0,
      backend: 'local',
    });
    expect(useAppStore.getState().vectorSearchStatus?.lastSyncAt).toBeUndefined();
  });

  it('resets cloudflare status when switching backend without a matching worker test', async () => {
    const user = userEvent.setup();
    resetStore(true, { storageBackend: 'local', embeddingProvider: 'external-api' });
    useAppStore.setState({
      vectorSearchStatus: {
        connected: true,
        vectorCount: 12,
        dimensions: 1536,
        backend: 'local',
      },
    });
    render(<VectorSearchSettings t={t} />);

    await user.click(
      screen.getByRole('button', { name: /vectorSearchSettings\.storage-backend-cloudflare/ }),
    );
    await user.click(screen.getByRole('button', { name: 'vectorSearchSettings.save-changes' }));

    expect(useAppStore.getState().vectorSearchStatus).toMatchObject({
      connected: false,
      vectorCount: 0,
      dimensions: 0,
      backend: 'cloudflare',
    });
  });

  it('disables clearing the local index while indexing is running', () => {
    resetStore(false, { storageBackend: 'local', embeddingProvider: 'builtin-onnx' });
    useAppStore.setState({
      vectorSearchStatus: {
        connected: true,
        vectorCount: 5,
        dimensions: 512,
        backend: 'local',
      },
      vectorIndexingState: {
        isIndexing: true,
        phase: 'embedding',
        phaseDone: 1,
        phaseTotal: 5,
        pausedForQuery: false,
        result: null,
      },
    });
    render(<VectorSearchSettings t={t} />);

    const clearButton = screen.getByRole('button', {
      name: /vectorSearchSettings\.clear-local-index/,
    });
    expect(clearButton).toBeDisabled();
  });

  it('restores cached cloudflare vectorSearchStatus after switching to local and switching back', async () => {
    const user = userEvent.setup();
    resetStore(true, { storageBackend: 'cloudflare', embeddingProvider: 'external-api' });
    useAppStore.getState().setVectorSearchStatus({
      connected: true,
      vectorCount: 2500,
      dimensions: 1536,
      backend: 'cloudflare',
      engine: 'cloudflare',
      lastSyncAt: '2026-08-20T12:00:00.000Z',
    });

    render(<VectorSearchSettings t={t} />);

    // Switch to Local + Builtin ONNX and save
    await user.click(
      screen.getByRole('button', { name: /vectorSearchSettings\.storage-backend-local/ }),
    );
    await user.click(screen.getByRole('button', { name: 'vectorSearchSettings.save-changes' }));
    expect(useAppStore.getState().vectorSearchStatus).toMatchObject({
      backend: 'local',
      vectorCount: 0,
    });

    // Switch back to Cloudflare + External API and save
    await user.click(
      screen.getByRole('button', { name: /vectorSearchSettings\.storage-backend-cloudflare/ }),
    );
    await user.click(screen.getByRole('button', { name: 'vectorSearchSettings.save-changes' }));

    expect(useAppStore.getState().vectorSearchStatus).toMatchObject({
      connected: true,
      vectorCount: 2500,
      dimensions: 1536,
      backend: 'cloudflare',
      engine: 'cloudflare',
      lastSyncAt: '2026-08-20T12:00:00.000Z',
    });
  });

  it('restores cached local status for the selected model instead of the previous model live status', async () => {
    const user = userEvent.setup();
    resetStore(true, { storageBackend: 'local', embeddingProvider: 'builtin-onnx' });
    const savedConfig = useAppStore.getState().vectorSearchConfig;
    const previousIdentity = resolveVectorIndexIdentity(savedConfig, null);
    const nextIdentity = resolveVectorIndexIdentity(
      { ...savedConfig, builtinModelId: 'bge-small-en-v1.5' },
      null,
    );
    const previousStatus = {
      connected: true,
      vectorCount: 10,
      dimensions: 512,
      backend: 'local' as const,
      engine: 'sqlite' as const,
    };
    const cachedStatus = {
      connected: true,
      vectorCount: 24,
      dimensions: 384,
      backend: 'local' as const,
      engine: 'sqlite' as const,
      lastSyncAt: '2026-08-20T12:00:00.000Z',
    };
    mocks.localVectorStatus = {
      vectorCount: previousStatus.vectorCount,
      dimensions: previousStatus.dimensions,
      engine: previousStatus.engine,
    };
    useAppStore.setState({
      vectorSearchStatus: previousStatus,
      vectorSearchStatusByIdentity: {
        [previousIdentity]: previousStatus,
        [nextIdentity]: cachedStatus,
      },
    });

    render(<VectorSearchSettings t={t} />);
    await user.click(screen.getByRole('radio', { name: /BGE-Small-EN v1\.5/ }));
    await user.click(screen.getByRole('button', { name: 'vectorSearchSettings.save-changes' }));

    expect(useAppStore.getState().vectorSearchStatus).toMatchObject({
      vectorCount: 24,
      dimensions: 384,
      backend: 'local',
      lastSyncAt: '2026-08-20T12:00:00.000Z',
    });
  });

  it('renders Sync Remote State button on the right side of the Index Management button container for Cloudflare and hides it for Local', async () => {
    const user = userEvent.setup();
    resetStore(true, { storageBackend: 'cloudflare', embeddingProvider: 'external-api' });
    mocks.syncRemoteIndexState.mockResolvedValue({
      status: 'recovered',
      recoveredCount: 1200,
      remoteVectorCount: 1200,
      remoteDimensions: 1536,
      expectedDimensions: 1536,
    });
    mocks.remoteSyncResult = {
      status: 'recovered',
      recoveredCount: 1200,
      remoteVectorCount: 1200,
      remoteDimensions: 1536,
      expectedDimensions: 1536,
    };

    try {
      const { rerender } = render(<VectorSearchSettings t={t} />);

      const rebuildBtn = screen.getByRole('button', {
        name: /vectorSearchSettings\.rebuild-vector-index/,
      });
      const incrementalBtn = screen.getByRole('button', {
        name: /vectorSearchSettings\.incremental-index/,
      });
      const syncButton = screen.getByRole('button', {
        name: /vectorSearchSettings\.sync-remote-index-state/,
      });

      // Same button container, positioned to the right of Rebuild and Incremental
      expect(syncButton.parentElement).toBe(rebuildBtn.parentElement);
      expect(syncButton.parentElement).toBe(incrementalBtn.parentElement);
      expect(
        incrementalBtn.compareDocumentPosition(syncButton) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(syncButton.className).toContain('ml-auto');
      expect(syncButton).toHaveAttribute(
        'title',
        'vectorSearchSettings.sync-remote-index-state-desc',
      );
      expect(syncButton).toBeEnabled();

      await user.click(syncButton);
      expect(mocks.syncRemoteIndexState).toHaveBeenCalledTimes(1);
      expect(
        screen.getByText('vectorSearchSettings.remote-sync-recovered(count=1200,total=1200)'),
      ).toBeInTheDocument();

      // Switching to Local storage backend hides the Sync Remote State button and its alert
      await user.click(
        screen.getByRole('button', { name: /vectorSearchSettings\.storage-backend-local/ }),
      );
      expect(
        screen.queryByRole('button', { name: /vectorSearchSettings\.sync-remote-index-state/ }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText('vectorSearchSettings.remote-sync-recovered(count=1200,total=1200)'),
      ).not.toBeInTheDocument();

      // Loading state disables Sync, Rebuild, and Incremental buttons and displays syncing text
      await user.click(
        screen.getByRole('button', { name: /vectorSearchSettings\.storage-backend-cloudflare/ }),
      );
      mocks.syncingRemoteState = true;
      rerender(<VectorSearchSettings t={t} />);
      const syncingBtn = screen.getByRole('button', {
        name: /vectorSearchSettings\.syncing-remote-index-state/,
      });
      expect(syncingBtn).toBeDisabled();
      expect(syncingBtn).toHaveAttribute('aria-busy', 'true');
      expect(
        screen.getByRole('button', { name: /vectorSearchSettings\.rebuild-vector-index/ }),
      ).toBeDisabled();
      expect(
        screen.getByRole('button', { name: /vectorSearchSettings\.incremental-index/ }),
      ).toBeDisabled();
    } finally {
      mocks.remoteSyncResult = null;
      mocks.syncingRemoteState = false;
    }
  });

  it('disables Sync Remote State when Cloudflare Worker is unconfigured and renders warning/error/empty feedback states', () => {
    resetStore(false, { storageBackend: 'cloudflare', embeddingProvider: 'external-api' });
    const { rerender } = render(<VectorSearchSettings t={t} />);

    const syncButton = screen.getByRole('button', {
      name: /vectorSearchSettings\.sync-remote-index-state/,
    });
    expect(syncButton).toBeDisabled();
    expect(screen.getByText('vectorSearchSettings.prereq-missing-worker-url')).toBeInTheDocument();
    expect(screen.getByText('vectorSearchSettings.prereq-missing-auth-token')).toBeInTheDocument();

    try {
      // Worker outdated -> warning alert
      mocks.remoteSyncResult = {
        status: 'worker-outdated',
        recoveredCount: 0,
        remoteVectorCount: 42,
        remoteDimensions: 1536,
        expectedDimensions: 1536,
      };
      rerender(<VectorSearchSettings t={t} />);
      expect(
        screen.getByText('vectorSearchSettings.remote-sync-worker-outdated(count=42)'),
      ).toBeInTheDocument();
      expect(screen.getByRole('alert').className).toContain('bg-warning-tint');

      // Dimension mismatch -> warning alert
      mocks.remoteSyncResult = {
        status: 'dimension-mismatch',
        recoveredCount: 0,
        remoteVectorCount: 42,
        remoteDimensions: 768,
        expectedDimensions: 1536,
      };
      rerender(<VectorSearchSettings t={t} />);
      expect(
        screen.getByText(
          'vectorSearchSettings.remote-sync-dimension-mismatch(remoteDimensions=768,modelDimensions=1536)',
        ),
      ).toBeInTheDocument();

      // Already synced -> default alert
      mocks.remoteSyncResult = {
        status: 'already-synced',
        recoveredCount: 0,
        remoteVectorCount: 42,
        remoteDimensions: 1536,
        expectedDimensions: 1536,
      };
      rerender(<VectorSearchSettings t={t} />);
      expect(
        screen.getByText('vectorSearchSettings.remote-sync-already-synced(total=42)'),
      ).toBeInTheDocument();

      // Remote empty -> default alert
      mocks.remoteSyncResult = {
        status: 'remote-empty',
        recoveredCount: 0,
        remoteVectorCount: 0,
        remoteDimensions: 0,
        expectedDimensions: 1536,
      };
      rerender(<VectorSearchSettings t={t} />);
      expect(screen.getByText('vectorSearchSettings.remote-sync-remote-empty')).toBeInTheDocument();

      // Error -> destructive alert
      mocks.remoteSyncResult = {
        status: 'error',
        recoveredCount: 0,
        remoteVectorCount: 0,
        remoteDimensions: 0,
        expectedDimensions: 1536,
        error: 'Network unreachable',
      };
      rerender(<VectorSearchSettings t={t} />);
      expect(
        screen.getByText('vectorSearchSettings.remote-sync-failed(error=Network unreachable)'),
      ).toBeInTheDocument();
    } finally {
      mocks.remoteSyncResult = null;
    }
  });

  it('isolates draft status when switching from local indexed config to unconfigured cloudflare draft and restores on discard', async () => {
    const user = userEvent.setup();
    resetStore(false, { storageBackend: 'local', embeddingProvider: 'builtin-onnx' });
    const localIdentity = resolveVectorIndexIdentity({
      ...useAppStore.getState().vectorSearchConfig,
      storageBackend: 'local',
      embeddingProvider: 'builtin-onnx',
      builtinModelId: 'bge-small-zh-v1.5',
    });
    useAppStore.setState({
      vectorSearchStatus: {
        connected: true,
        vectorCount: 350,
        dimensions: 512,
        backend: 'local',
        modelId: 'bge-small-zh-v1.5',
      },
      vectorSearchStatusByIdentity: {
        [localIdentity]: {
          connected: true,
          vectorCount: 350,
          dimensions: 512,
          backend: 'local',
          modelId: 'bge-small-zh-v1.5',
        },
      },
    });
    render(<VectorSearchSettings t={t} />);

    expect(screen.getAllByText(/350/).length).toBeGreaterThan(0);
    expect(screen.queryByText('vectorSearchSettings.unsaved-draft-badge')).not.toBeInTheDocument();

    // Switch draft to Cloudflare (unconfigured) without saving
    await user.click(
      screen.getByRole('button', { name: /vectorSearchSettings\.storage-backend-cloudflare/ }),
    );

    // Unsaved draft badges appear; 350 local count must not leak; no false dimension mismatch
    expect(screen.getAllByText('vectorSearchSettings.unsaved-draft-badge').length).toBeGreaterThan(
      0,
    );
    expect(screen.queryByText(/350/)).not.toBeInTheDocument();
    expect(
      screen.queryByText('vectorSearchSettings.dimension-mismatch-title'),
    ).not.toBeInTheDocument();
    expect(screen.getByText('vectorSearchSettings.worker-not-connected')).toBeInTheDocument();

    // Discard changes restores saved local status
    await user.click(screen.getByRole('button', { name: 'vectorSearchSettings.discard-changes' }));
    expect(screen.queryByText('vectorSearchSettings.unsaved-draft-badge')).not.toBeInTheDocument();
    expect(screen.getAllByText(/350/).length).toBeGreaterThan(0);
  });

  it('calls refreshLocalVectorStatus on demand when switching local builtin model drafts', async () => {
    const user = userEvent.setup();
    resetStore(false, { storageBackend: 'local', embeddingProvider: 'builtin-onnx' });
    render(<VectorSearchSettings t={t} />);

    await waitFor(() => {
      expect(mocks.refreshLocalVectorStatus).toHaveBeenCalledWith('builtin:bge-small-zh-v1.5');
    });

    await user.click(screen.getByRole('radio', { name: /BGE-Small-EN v1\.5/ }));
    await waitFor(() => {
      expect(mocks.refreshLocalVectorStatus).toHaveBeenCalledWith('builtin:bge-small-en-v1.5');
    });
  });

  it('shows independent Result Reranking card for external-api with mirror selector and two-stage hint', async () => {
    const user = userEvent.setup();
    mocks.onnxAvailable = true;
    mocks.onnxModels = [
      { id: 'ms-marco-MiniLM-L-6-v2', task: 'rerank', downloaded: true },
      { id: 'bge-reranker-base', task: 'rerank', downloaded: false },
      { id: 'bge-reranker-v2-m3', task: 'rerank', downloaded: false },
    ];
    resetStore(true, { storageBackend: 'cloudflare', embeddingProvider: 'external-api' });
    render(<VectorSearchSettings t={t} />);

    // Result Reranking card is present for external-api
    expect(screen.getByText('vectorSearchSettings.result-reranking-section')).toBeInTheDocument();
    const rerankSwitch = screen.getByRole('switch', {
      name: 'vectorSearchSettings.enable-local-onnx-rerank',
    });
    expect(rerankSwitch).toBeInTheDocument();

    // Enable local ONNX rerank (while cloud AI rerank is already enabled in resetStore)
    await user.click(rerankSwitch);

    // Shows 3 rerank model presets, mirror selector for external-api, and two-stage hint
    expect(screen.getByRole('radio', { name: /MS-MARCO MiniLM-L6-v2/ })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /BGE-Reranker-Base/ })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /BGE-Reranker-v2-M3/ })).toBeInTheDocument();
    expect(screen.getByText('vectorSearchSettings.model-download-mirror')).toBeInTheDocument();
    expect(screen.getByText('vectorSearchSettings.rerank-two-stage-hint')).toBeInTheDocument();
  });

  it('supports scoped local index clearing and displays per-model breakdown badges', async () => {
    const user = userEvent.setup();
    mocks.confirm.mockResolvedValue(true);
    resetStore(false, { storageBackend: 'local', embeddingProvider: 'builtin-onnx' });
    mocks.localVectorStatus = {
      vectorCount: 0,
      dimensions: 0,
      engine: 'sqlite',
      modelId: 'builtin:bge-small-zh-v1.5',
      totalVectorCount: 45,
      modelBreakdown: [{ modelId: 'builtin:bge-small-en-v1.5', vectorCount: 45, dimensions: 384 }],
    };
    const { rerender } = render(<VectorSearchSettings t={t} />);

    // Breakdown badge renders
    expect(
      screen.getByText(
        /vectorSearchSettings\.local-model-breakdown-item\(model=.*45.*384|BGE-Small-EN v1\.5.*45/,
      ),
    ).toBeInTheDocument();

    // Current model has 0 vectors -> clear current model is disabled, clear all local is enabled
    const clearCurrentBtn = screen.getByRole('button', {
      name: /vectorSearchSettings\.clear-current-model-index/,
    });
    const clearAllBtn = screen.getByRole('button', {
      name: /vectorSearchSettings\.clear-local-index/,
    });
    expect(clearCurrentBtn).toBeDisabled();
    expect(clearAllBtn).toBeEnabled();

    await user.click(clearAllBtn);
    await waitFor(() => {
      expect(mocks.clearLocalIndex).toHaveBeenCalledWith(
        expect.objectContaining({ scope: 'all-local' }),
      );
    });

    // When current model has vectors, clear current model is enabled and passes scope: 'current-model'
    mocks.localVectorStatus = {
      vectorCount: 12,
      dimensions: 512,
      engine: 'sqlite',
      modelId: 'builtin:bge-small-zh-v1.5',
      totalVectorCount: 57,
      modelBreakdown: [
        { modelId: 'builtin:bge-small-zh-v1.5', vectorCount: 12, dimensions: 512 },
        { modelId: 'builtin:bge-small-en-v1.5', vectorCount: 45, dimensions: 384 },
      ],
    };
    rerender(<VectorSearchSettings t={t} />);
    expect(clearCurrentBtn).toBeEnabled();

    await user.click(clearCurrentBtn);
    await waitFor(() => {
      expect(mocks.clearLocalIndex).toHaveBeenCalledWith(
        expect.objectContaining({
          scope: 'current-model',
          modelId: 'builtin:bge-small-zh-v1.5',
        }),
      );
    });
  });

  it('supports keyboard navigation in OnnxModelRadioGroup, accessible custom mirror label, delete spinner, and inline download error retry', async () => {
    const user = userEvent.setup();
    mocks.onnxAvailable = true;
    mocks.onnxModels = [
      { id: 'bge-small-zh-v1.5', task: 'embedding', downloaded: true, sizeBytes: 24 * 1024 * 1024 },
      { id: 'bge-small-en-v1.5', task: 'embedding', downloaded: false },
    ];
    mocks.onnxDownloadProgress = {
      'bge-small-en-v1.5': {
        modelId: 'bge-small-en-v1.5',
        status: 'error',
        downloadedBytes: 0,
        totalBytes: 0,
        error: 'ECONNRESET',
      },
    };
    resetStore(false, { storageBackend: 'local', embeddingProvider: 'builtin-onnx' });
    render(<VectorSearchSettings t={t} />);

    // 1. Keyboard navigation in OnnxModelRadioGroup (ArrowDown, Home, End)
    const zhRadio = screen.getByRole('radio', { name: /BGE-Small-ZH v1\.5/ });
    const enRadio = screen.getByRole('radio', { name: /BGE-Small-EN v1\.5/ });
    expect(zhRadio).toHaveAttribute('tabindex', '0');
    expect(enRadio).toHaveAttribute('tabindex', '-1');

    zhRadio.focus();
    fireEvent.keyDown(zhRadio, { key: 'ArrowDown' });
    expect(enRadio).toHaveAttribute('aria-checked', 'true');
    expect(enRadio).toHaveAttribute('tabindex', '0');

    fireEvent.keyDown(enRadio, { key: 'Home' });
    expect(zhRadio).toHaveAttribute('aria-checked', 'true');

    // 2. Persistent inline error notice with role="alert" and Retry button
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('ECONNRESET');
    const retryBtn = screen.getByRole('button', { name: /vectorSearchSettings\.retry-download/ });
    await user.click(retryBtn);
    expect(mocks.downloadOnnxModel).toHaveBeenCalledWith('bge-small-en-v1.5', undefined);

    // 3. Explicit label for custom mirror URL input
    await user.click(screen.getByRole('button', { name: 'vectorSearchSettings.mirror-custom' }));
    expect(
      screen.getByLabelText('vectorSearchSettings.mirror-custom-url-label'),
    ).toBeInTheDocument();

    // 4. Delete button shows spinning LoaderCircle while deleting
    let resolveDelete!: (val: { ok: boolean; freedBytes?: number }) => void;
    mocks.deleteOnnxModel.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDelete = resolve;
        }),
    );
    mocks.confirm.mockResolvedValueOnce(true);
    const deleteBtn = screen.getByRole('button', {
      name: 'vectorSearchSettings.delete-model',
    });
    await user.click(deleteBtn);
    await waitFor(() => {
      expect(deleteBtn.querySelector('.animate-spin')).not.toBeNull();
    });
    await act(async () => {
      resolveDelete({ ok: true, freedBytes: 1024 });
    });
  });
});

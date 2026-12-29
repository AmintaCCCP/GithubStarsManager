import { useT } from '../i18n/useT';
import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useShallow } from 'zustand/react/shallow';
import { DEFAULT_AI_CACHE_SETTINGS, type Release } from '../types';
import { sendToRpcDownload } from '../services/rpcDownloadService';
import { AIService } from '../services/aiService';
import {
  hashReleaseBody,
  releaseSummaryCacheStorage,
} from '../services/releaseSummaryCacheStorage';
import { useAppStore } from '../store/useAppStore';
import { useDialog } from '../hooks/useDialog';
import { useAIConfigStatus } from '../hooks/useAIConfigStatus';
import { requireActiveAIConfig, type AIConfigStatus } from '../utils/configGuards';
import {
  classifyReleaseSummaryError,
  type ReleaseSummaryErrorInfo,
} from '../utils/releaseSummaryError';
import { formatRpcDownloadError } from '../utils/rpcDownloadError';
import { navigateToSettingsTab } from '../utils/settingsNavigation';
import { useUserFacingError } from '../utils/userFacingError';
import { createAbortError } from '../utils/abortUtils';
import { logger } from '../services/logger';
import { isTrustedGitHubAuthUrl, type ReleaseAssetWithDigest } from '../utils/releaseDownloadLinks';
import {
  findChecksumManifestCandidates,
  lookupSha256InChecksumText,
  resolveSyncExpectedSha256,
} from '../features/releases/application/releaseChecksumParser';

export type DesktopDownloadStatus = 'downloading' | 'completed' | 'failed' | 'canceled';
export type DesktopChecksumStatus = 'verified' | 'mismatch' | 'unverified' | 'fetch_failed';

const CHECKSUM_FILE_MAX_BYTES = 512 * 1024;
const CHECKSUM_FETCH_TIMEOUT_MS = 5000;
const CHECKSUM_PREFLIGHT_CONCURRENCY = 3;
const MAX_CHECKSUM_MANIFEST_FETCHES = 5;

/**
 * Races a non-abortable promise (e.g. Electron IPC without a cancel channel)
 * against an AbortSignal so shared-deadline / first-hit aborts settle promptly.
 */
function awaitWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(createAbortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(createAbortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

export interface ExpectedSha256Resolution {
  expectedSha256?: string;
  fetchFailed: boolean;
}

export function formatDesktopDownloadError(
  errorCode: string | null | undefined,
  errorMeta: Record<string, string | number> | null | undefined,
  fallbackError: string | null | undefined,
  t: (key: string, params?: Record<string, unknown>) => string,
): string {
  switch (errorCode) {
    case 'CHECKSUM_MISMATCH':
      return t('desktopDownloads.checksum-mismatch');
    case 'DOWNLOAD_INTERRUPTED':
      return t('desktopDownloads.error-interrupted');
    case 'AUTH_REQUIRED_FOR_RETRY':
      return t('desktopDownloads.error-auth-required');
    case 'DOWNLOAD_DIR_UNWRITABLE':
    case 'DIR_NOT_WRITABLE':
    case 'DIR_SAVE_FAILED':
    case 'DIR_RESET_FAILED':
      return t('desktopDownloads.error-dir-unwritable');
    case 'DOWNLOAD_DIR_INVALID':
    case 'DIR_PATH_INVALID':
    case 'DIR_PATH_REQUIRED':
      return t('desktopDownloads.error-dir-invalid');
    case 'DOWNLOAD_DIR_MISSING':
    case 'ENOENT':
      return t('desktopDownloads.error-dir-missing');
    case 'DISK_FULL':
    case 'ENOSPC':
      return t('desktopDownloads.error-disk-full');
    case 'PERMISSION_DENIED':
    case 'EACCES':
    case 'EPERM':
    case 'EROFS':
      return t('desktopDownloads.error-permission-denied');
    case 'NETWORK_ERROR':
    case 'TIMEOUT':
    case 'ETIMEDOUT':
    case 'ECONNRESET':
    case 'ECONNREFUSED':
    case 'ENOTFOUND':
      return t('desktopDownloads.error-network');
    case 'HTTP_ERROR':
      return t('desktopDownloads.error-http', {
        status: errorMeta?.status ?? '',
      });
    case 'FILE_NOT_FOUND':
      return t('desktopDownloads.file-not-found');
    case 'INVALID_DOWNLOAD_URL':
    case 'INVALID_URL':
    case 'INVALID_REQUEST':
    case 'AUTH_HTTPS_REQUIRED':
    case 'AUTH_HOST_UNTRUSTED':
    case 'AUTH_REDIRECT_NON_HTTPS':
      return t('desktopDownloads.error-invalid-url');
    case 'TASK_BUSY':
      return t('desktopDownloads.error-task-busy');
    case 'TASK_NOT_FOUND':
      return t('desktopDownloads.retry-failed');
    default:
      return fallbackError || t('desktopDownloads.failed');
  }
}

async function discardResponseBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel?.();
  } catch {
    /* ignore body cleanup errors */
  }
}

async function readResponseTextWithinLimit(
  response: Response,
  maxBytes: number,
): Promise<string | null> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

export interface DesktopDownloadTask {
  id: string;
  key: string;
  url: string;
  fileName: string;
  repoFullName: string;
  tagName: string;
  status: DesktopDownloadStatus;
  receivedBytes: number;
  totalBytes: number;
  speedBytesPerSec: number;
  filePath: string;
  sha256: string | null;
  expectedSha256?: string | null;
  checksumStatus?: DesktopChecksumStatus;
  error: string | null;
  errorCode?: string | null;
  errorMeta?: Record<string, string | number> | null;
  requiresAuth?: boolean;
  startedAt: number;
  updatedAt: number;
}

export interface DesktopDownloadStartRequest {
  url: string;
  fileName: string;
  key: string;
  size?: number;
  repoFullName?: string;
  tagName?: string;
  authToken?: string;
  expectedSha256?: string;
  checksumFetchFailed?: boolean;
  promptSaveDialog?: boolean;
}

/**
 * 按优先级自动解析 Release 资产的期望 SHA-256，并区分「未提供校验文件」与「拉取校验文件失败」：
 * 1. GitHub 资产原生 `digest` 字段；
 * 2. Release `body` 正文中的内联哈希；
 * 3. 同版本 `.sha256` / `SHA256SUMS` / `checksums.txt` 校验文件：
 *    Electron 桌面端优先经主进程 IPC 代发（规避 file:// CORS 并复用桌面代理），
 *    非桌面环境回退浏览器 fetch（限 <= 512 KB 与 5 秒超时，失败安全降级）。
 */
export async function resolveExpectedSha256DetailsForAsset(
  release: Release | undefined,
  target: { name: string; assetId?: number; digest?: string | null },
  options?: {
    authToken?: string | null;
    signal?: AbortSignal;
    concurrency?: number;
    totalTimeoutMs?: number;
  },
): Promise<ExpectedSha256Resolution> {
  if (!release) {
    const syncOnly = resolveSyncExpectedSha256(
      { name: target.name, digest: target.digest },
      undefined,
    );
    return { expectedSha256: syncOnly?.sha256, fetchFailed: false };
  }

  const releaseAssets = Array.isArray(release.assets) ? release.assets : [];
  const matchedAsset =
    target.assetId !== undefined
      ? (releaseAssets.find((a) => a.id === target.assetId) as ReleaseAssetWithDigest | undefined)
      : (releaseAssets.find((a) => a.name === target.name) as ReleaseAssetWithDigest | undefined);

  const syncMatch = resolveSyncExpectedSha256(
    { name: target.name, digest: target.digest ?? matchedAsset?.digest ?? null },
    release.body,
  );
  if (syncMatch) return { expectedSha256: syncMatch.sha256, fetchFailed: false };

  const candidates = findChecksumManifestCandidates(releaseAssets, target.name)
    .slice(0, MAX_CHECKSUM_MANIFEST_FETCHES)
    .filter(
      (candidate) =>
        candidate.asset.size <= CHECKSUM_FILE_MAX_BYTES &&
        Boolean(candidate.asset.browser_download_url),
    );
  if (candidates.length === 0) return { expectedSha256: undefined, fetchFailed: false };
  if (options?.signal?.aborted) return { expectedSha256: undefined, fetchFailed: false };

  const bridge = getElectronDownloadsBridge();
  const totalTimeoutMs =
    typeof options?.totalTimeoutMs === 'number' && options.totalTimeoutMs > 0
      ? options.totalTimeoutMs
      : CHECKSUM_FETCH_TIMEOUT_MS;
  const concurrency = Math.max(
    1,
    Math.min(
      typeof options?.concurrency === 'number' && options.concurrency > 0
        ? Math.floor(options.concurrency)
        : CHECKSUM_PREFLIGHT_CONCURRENCY,
      candidates.length,
    ),
  );
  const deadline = Date.now() + totalTimeoutMs;
  const preflightController = new AbortController();
  const onExternalAbort = () => preflightController.abort();
  options?.signal?.addEventListener('abort', onExternalAbort, { once: true });
  const totalTimer = setTimeout(() => preflightController.abort(), totalTimeoutMs);

  let attemptedFetch = false;
  let anyFetchSucceeded = false;
  let foundSha256: string | undefined;
  let nextIndex = 0;

  const runWorker = async () => {
    while (nextIndex < candidates.length) {
      if (foundSha256 || preflightController.signal.aborted) return;
      const candidate = candidates[nextIndex++];
      const downloadUrl = candidate.asset.browser_download_url;
      if (!downloadUrl) continue;

      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        preflightController.abort();
        return;
      }

      attemptedFetch = true;
      const trustedToken =
        options?.authToken && isTrustedGitHubAuthUrl(downloadUrl) ? options.authToken : undefined;

      if (bridge?.fetchChecksumManifest) {
        try {
          const res = await awaitWithAbort(
            bridge.fetchChecksumManifest({
              url: downloadUrl,
              ...(trustedToken ? { authToken: trustedToken } : {}),
              maxBytes: CHECKSUM_FILE_MAX_BYTES,
              timeoutMs: Math.max(100, remainingMs),
            }),
            preflightController.signal,
          );
          if (foundSha256 || preflightController.signal.aborted) return;
          if (!res.success || typeof res.text !== 'string') {
            continue;
          }
          anyFetchSucceeded = true;
          const found = lookupSha256InChecksumText(
            res.text,
            target.name,
            candidate.isDedicatedFile,
          );
          if (found && !foundSha256) {
            foundSha256 = found;
            preflightController.abort();
            return;
          }
        } catch {
          // IPC 异常时记录为拉取失败，继续尝试其余候选文件
        }
        continue;
      }

      try {
        const headers: Record<string, string> = {};
        if (trustedToken) {
          headers.Authorization = `Bearer ${trustedToken}`;
        }
        const response = await fetch(downloadUrl, {
          signal: preflightController.signal,
          headers,
        });
        if (!response.ok) {
          await discardResponseBody(response);
          continue;
        }

        const contentLength = Number(response.headers.get('content-length') ?? '0');
        if (Number.isFinite(contentLength) && contentLength > CHECKSUM_FILE_MAX_BYTES) {
          await discardResponseBody(response);
          continue;
        }

        const text = await readResponseTextWithinLimit(response, CHECKSUM_FILE_MAX_BYTES);
        if (text === null) continue;
        if (foundSha256 || preflightController.signal.aborted) return;

        anyFetchSucceeded = true;
        const found = lookupSha256InChecksumText(text, target.name, candidate.isDedicatedFile);
        if (found && !foundSha256) {
          foundSha256 = found;
          preflightController.abort();
          return;
        }
      } catch {
        // 拉取校验文件失败或被中止时安全降级，绝不阻塞主下载链路
      }
    }
  };

  try {
    await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
  } finally {
    clearTimeout(totalTimer);
    options?.signal?.removeEventListener('abort', onExternalAbort);
  }

  return {
    expectedSha256: foundSha256,
    fetchFailed: !foundSha256 && attemptedFetch && !anyFetchSucceeded && !options?.signal?.aborted,
  };
}

export function getSyncExpectedSha256ForAsset(
  release: Release | undefined,
  target: { name: string; assetId?: number; digest?: string | null },
): string | null {
  const releaseAssets = release && Array.isArray(release.assets) ? release.assets : [];
  const matchedAsset =
    release && target.assetId !== undefined
      ? (releaseAssets.find((a) => a.id === target.assetId) as ReleaseAssetWithDigest | undefined)
      : release
        ? (releaseAssets.find((a) => a.name === target.name) as ReleaseAssetWithDigest | undefined)
        : undefined;
  return (
    resolveSyncExpectedSha256(
      { name: target.name, digest: target.digest ?? matchedAsset?.digest ?? null },
      release?.body,
    )?.sha256 ?? null
  );
}

export function hasAsyncChecksumManifestForAsset(
  release: Release | undefined,
  assetName: string,
): boolean {
  if (!release || !Array.isArray(release.assets) || release.assets.length === 0) return false;
  return findChecksumManifestCandidates(release.assets, assetName).length > 0;
}

export interface DesktopDownloadDirInfo {
  downloadDir: string;
  defaultDir: string;
  isCustom: boolean;
}

export interface DesktopDownloadDirMutationResult extends DesktopDownloadDirInfo {
  success: boolean;
  canceled?: boolean;
  error?: string;
  code?: string;
  errorCode?: string;
  errorMeta?: Record<string, string | number>;
}

interface ElectronDownloadsBridge {
  start: (request: DesktopDownloadStartRequest) => Promise<
    | { success: true; task: DesktopDownloadTask }
    | {
        success: false;
        canceled?: boolean;
        error?: string;
        code?: string;
        errorCode?: string;
        errorMeta?: Record<string, string | number>;
      }
  >;
  cancel: (
    taskId: string,
  ) => Promise<{ success: boolean; error?: string; code?: string; errorCode?: string }>;
  retry: (
    taskId: string,
    options?: {
      authToken?: string;
      expectedSha256?: string | null;
      checksumFetchFailed?: boolean;
    },
  ) => Promise<
    | { success: true; task: DesktopDownloadTask }
    | {
        success: false;
        error?: string;
        code?: string;
        errorCode?: string;
        errorMeta?: Record<string, string | number>;
      }
  >;
  updateChecksum?: (
    taskId: string,
    payload: { expectedSha256?: string | null; checksumFetchFailed?: boolean },
  ) => Promise<
    | { success: true; task: DesktopDownloadTask }
    | {
        success: false;
        error?: string;
        code?: string;
        errorCode?: string;
      }
  >;
  list: () => Promise<DesktopDownloadTask[]>;
  clearCompleted: () => Promise<{ success: boolean; removed: number }>;
  revealInFolder: (
    taskId: string,
  ) => Promise<{ success: boolean; code?: string; errorCode?: string; error?: string }>;
  fetchChecksumManifest?: (request: {
    url: string;
    authToken?: string;
    maxBytes?: number;
    timeoutMs?: number;
  }) => Promise<{
    success: boolean;
    text?: string;
    error?: string;
    code?: string;
    errorCode?: string;
    errorMeta?: Record<string, string | number>;
  }>;
  getDownloadDir?: () => Promise<DesktopDownloadDirInfo>;
  selectDownloadDir?: () => Promise<DesktopDownloadDirMutationResult>;
  resetDownloadDir?: () => Promise<DesktopDownloadDirMutationResult>;
  onUpdated: (listener: (tasks: DesktopDownloadTask[]) => void) => () => void;
}

function getElectronDownloadsBridge(): ElectronDownloadsBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { electronAPI?: { downloads?: ElectronDownloadsBridge } })
    .electronAPI?.downloads;
}

export function isDesktopDownloaderAvailable(): boolean {
  return Boolean(getElectronDownloadsBridge());
}

export function isDesktopDownloadDirSupported(): boolean {
  const bridge = getElectronDownloadsBridge();
  return Boolean(bridge?.getDownloadDir && bridge?.selectDownloadDir && bridge?.resetDownloadDir);
}

export async function getDesktopDownloadDir(): Promise<DesktopDownloadDirInfo | null> {
  const bridge = getElectronDownloadsBridge();
  if (!bridge?.getDownloadDir) return null;
  return bridge.getDownloadDir();
}

export async function selectDesktopDownloadDir(): Promise<DesktopDownloadDirMutationResult | null> {
  const bridge = getElectronDownloadsBridge();
  if (!bridge?.selectDownloadDir) return null;
  return bridge.selectDownloadDir();
}

export async function resetDesktopDownloadDir(): Promise<DesktopDownloadDirMutationResult | null> {
  const bridge = getElectronDownloadsBridge();
  if (!bridge?.resetDownloadDir) return null;
  return bridge.resetDownloadDir();
}

const EMPTY_DESKTOP_DOWNLOADS: DesktopDownloadTask[] = [];
const EMPTY_PREPARING_KEYS: ReadonlySet<string> = new Set();
let desktopDownloadTasks: DesktopDownloadTask[] = EMPTY_DESKTOP_DOWNLOADS;
let desktopPreparingKeys: ReadonlySet<string> = EMPTY_PREPARING_KEYS;
const desktopPreparingKeySet = new Set<string>();
const desktopPreparingControllers = new Map<
  string,
  { controller: AbortController; mode: 'active' | 'canceled' | 'skipped'; started: boolean }
>();

function isPreparingEntryCanceled(entry: { mode: 'active' | 'canceled' | 'skipped' }): boolean {
  return entry.mode === 'canceled';
}

const desktopDownloadListeners = new Set<() => void>();
const desktopPreparingListeners = new Set<() => void>();
let desktopDownloadUnsubscribe: (() => void) | null = null;
let desktopDownloadHydratedBridge: ElectronDownloadsBridge | null = null;

function emitDesktopDownloads(next: DesktopDownloadTask[]) {
  desktopDownloadTasks = next;
  for (const listener of desktopDownloadListeners) listener();
}

function emitDesktopPreparing() {
  desktopPreparingKeys =
    desktopPreparingKeySet.size === 0 ? EMPTY_PREPARING_KEYS : new Set(desktopPreparingKeySet);
  for (const listener of desktopPreparingListeners) listener();
}

export function beginDesktopDownloadPreparing(key: string): boolean {
  if (desktopPreparingKeySet.has(key)) return false;
  desktopPreparingKeySet.add(key);
  emitDesktopPreparing();
  return true;
}

export function endDesktopDownloadPreparing(key: string): void {
  desktopPreparingControllers.delete(key);
  if (!desktopPreparingKeySet.delete(key)) return;
  emitDesktopPreparing();
}

function ensureDesktopDownloadsSubscribed() {
  const bridge = getElectronDownloadsBridge();
  if (!bridge) return;
  if (desktopDownloadHydratedBridge === bridge) return;
  desktopDownloadUnsubscribe?.();
  desktopDownloadHydratedBridge = bridge;
  desktopDownloadUnsubscribe = bridge.onUpdated((tasks) => {
    if (Array.isArray(tasks)) emitDesktopDownloads(tasks);
  });
  void bridge
    .list()
    .then((tasks) => {
      if (Array.isArray(tasks) && desktopDownloadHydratedBridge === bridge) {
        emitDesktopDownloads(tasks);
      }
    })
    .catch(() => {});
}

export function useDesktopReleaseDownloads() {
  const { toast } = useDialog();
  const t = useT('releases');
  const supported = isDesktopDownloaderAvailable();

  useEffect(() => {
    ensureDesktopDownloadsSubscribed();
  }, [supported]);

  const tasks = useSyncExternalStore(
    (listener) => {
      desktopDownloadListeners.add(listener);
      return () => desktopDownloadListeners.delete(listener);
    },
    () => desktopDownloadTasks,
    () => EMPTY_DESKTOP_DOWNLOADS,
  );

  const preparingKeys = useSyncExternalStore(
    (listener) => {
      desktopPreparingListeners.add(listener);
      return () => desktopPreparingListeners.delete(listener);
    },
    () => desktopPreparingKeys,
    () => EMPTY_PREPARING_KEYS,
  );

  const tasksByKey = useMemo(() => {
    const map = new Map<string, DesktopDownloadTask>();
    // Tasks are ordered newest-first; keep the most recent task per asset key
    for (const task of tasks) {
      if (!map.has(task.key)) map.set(task.key, task);
    }
    return map;
  }, [tasks]);

  const activeCount = useMemo(
    () => tasks.filter((task) => task.status === 'downloading').length,
    [tasks],
  );

  const startDownload = useCallback(
    async (request: DesktopDownloadStartRequest) => {
      const bridge = getElectronDownloadsBridge();
      if (!bridge) return { success: false as const };
      ensureDesktopDownloadsSubscribed();
      try {
        const result = await bridge.start(request);
        if (!result.success && !result.canceled) {
          const errorCode = result.errorCode ?? result.code;
          const message = errorCode
            ? formatDesktopDownloadError(errorCode, result.errorMeta, result.error, t)
            : result.error || t('desktopDownloads.start-failed');
          toast(message, 'error');
        }
        return result;
      } catch {
        toast(t('desktopDownloads.start-failed'), 'error');
        return { success: false as const };
      }
    },
    [t, toast],
  );

  const [reverifyingTaskIds, setReverifyingTaskIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const prepareAndStartDownload = useCallback(
    async (
      key: string,
      buildRequest: (context: {
        signal: AbortSignal;
      }) => Promise<DesktopDownloadStartRequest | null> | DesktopDownloadStartRequest | null,
    ) => {
      if (!beginDesktopDownloadPreparing(key)) {
        return { success: false as const, skipped: true as const };
      }
      const entry: {
        controller: AbortController;
        mode: 'active' | 'canceled' | 'skipped';
        started: boolean;
      } = {
        controller: new AbortController(),
        mode: 'active',
        started: false,
      };
      desktopPreparingControllers.set(key, entry);
      try {
        const request = await buildRequest({ signal: entry.controller.signal });
        if (entry.mode === 'canceled' || entry.mode === 'skipped' || !request) {
          return {
            success: false as const,
            ...(entry.mode === 'canceled' ? { canceled: true as const } : {}),
          };
        }
        entry.started = true;
        const result = await startDownload(request);
        if (isPreparingEntryCanceled(entry) && result.success) {
          const bridge = getElectronDownloadsBridge();
          if (bridge) {
            await bridge.cancel(result.task.id).catch(() => undefined);
          }
          return { success: false as const, canceled: true as const };
        }
        return result;
      } catch {
        if (entry.mode === 'active') {
          toast(t('desktopDownloads.start-failed'), 'error');
        }
        return { success: false as const };
      } finally {
        if (desktopPreparingControllers.get(key) === entry) {
          endDesktopDownloadPreparing(key);
        }
      }
    },
    [startDownload, t, toast],
  );

  const cancelPreparing = useCallback((key: string) => {
    const entry = desktopPreparingControllers.get(key);
    if (entry) {
      entry.mode = 'canceled';
      entry.controller.abort();
    }
    endDesktopDownloadPreparing(key);
  }, []);

  const skipChecksumAndStart = useCallback(
    async (
      key: string,
      request: Omit<DesktopDownloadStartRequest, 'expectedSha256' | 'checksumFetchFailed'>,
      backfillChecksum?: () => Promise<ExpectedSha256Resolution>,
    ) => {
      const entry = desktopPreparingControllers.get(key);
      if (!entry || entry.mode !== 'active' || entry.started) {
        return { success: false as const, skipped: true as const };
      }
      entry.mode = 'skipped';
      entry.controller.abort();
      endDesktopDownloadPreparing(key);

      const startResult = await startDownload({
        ...request,
        expectedSha256: undefined,
        checksumFetchFailed: false,
      });

      if (startResult.success && backfillChecksum) {
        const bridge = getElectronDownloadsBridge();
        if (bridge?.updateChecksum) {
          const startedTaskId = startResult.task.id;
          void backfillChecksum()
            .then((resolved) => {
              if (resolved.expectedSha256 || resolved.fetchFailed) {
                return bridge.updateChecksum?.(startedTaskId, {
                  expectedSha256: resolved.expectedSha256 ?? null,
                  checksumFetchFailed: resolved.fetchFailed,
                });
              }
              return undefined;
            })
            .catch(() => undefined);
        }
      }

      return startResult;
    },
    [startDownload],
  );

  const cancelDownload = useCallback(async (taskId: string) => {
    const bridge = getElectronDownloadsBridge();
    if (!bridge) return;
    await bridge.cancel(taskId);
  }, []);

  const retryDownload = useCallback(
    async (
      taskId: string,
      options?: { resolveChecksum?: () => Promise<ExpectedSha256Resolution> },
    ) => {
      const bridge = getElectronDownloadsBridge();
      if (!bridge) return;
      const existingTask = desktopDownloadTasks.find((task) => task.id === taskId);
      const state = useAppStore.getState();
      const token = state.githubToken;
      const shouldPassAuth =
        Boolean(token) &&
        (existingTask?.requiresAuth ||
          (existingTask?.url ? isTrustedGitHubAuthUrl(existingTask.url) : false));

      let checksumPatch:
        { expectedSha256: string | null; checksumFetchFailed: boolean } | undefined;
      if (options?.resolveChecksum) {
        try {
          const resolved = await options.resolveChecksum();
          checksumPatch = {
            expectedSha256: resolved.expectedSha256 ?? null,
            checksumFetchFailed: resolved.fetchFailed,
          };
        } catch {
          // Keep existing checksum metadata when refresh fails unexpectedly
        }
      } else if (
        existingTask &&
        (existingTask.checksumStatus === 'fetch_failed' || !existingTask.expectedSha256) &&
        existingTask.repoFullName &&
        existingTask.tagName &&
        Array.isArray(state.releases)
      ) {
        const matchingRelease = state.releases.find(
          (rel) =>
            rel.repository?.full_name === existingTask.repoFullName &&
            rel.tag_name === existingTask.tagName,
        );
        if (matchingRelease) {
          const resolved = await resolveExpectedSha256DetailsForAsset(
            matchingRelease,
            { name: existingTask.fileName },
            { authToken: token },
          );
          checksumPatch = {
            expectedSha256: resolved.expectedSha256 ?? null,
            checksumFetchFailed: resolved.fetchFailed,
          };
        }
      }

      const retryOptions =
        shouldPassAuth || checksumPatch
          ? {
              ...(shouldPassAuth ? { authToken: token! } : {}),
              ...(checksumPatch ?? {}),
            }
          : undefined;
      try {
        const result = retryOptions
          ? await bridge.retry(taskId, retryOptions)
          : await bridge.retry(taskId);
        if (!result.success) {
          const errorCode = result.errorCode ?? result.code;
          const message = errorCode
            ? formatDesktopDownloadError(errorCode, result.errorMeta, result.error, t)
            : result.error || t('desktopDownloads.retry-failed');
          toast(message, 'error');
        }
      } catch {
        toast(t('desktopDownloads.retry-failed'), 'error');
      }
    },
    [t, toast],
  );

  const reverifyDownloadChecksum = useCallback(
    async (taskId: string, resolveChecksum?: () => Promise<ExpectedSha256Resolution>) => {
      const bridge = getElectronDownloadsBridge();
      if (!bridge?.updateChecksum) return { success: false as const };
      const existingTask = desktopDownloadTasks.find((task) => task.id === taskId);
      if (!existingTask || existingTask.status !== 'completed') {
        return { success: false as const };
      }

      setReverifyingTaskIds((prev) => {
        const next = new Set(prev);
        next.add(taskId);
        return next;
      });

      try {
        let resolved: ExpectedSha256Resolution | undefined;
        if (resolveChecksum) {
          resolved = await resolveChecksum();
        } else {
          const state = useAppStore.getState();
          const matchingRelease = Array.isArray(state.releases)
            ? state.releases.find(
                (rel) =>
                  rel.repository?.full_name === existingTask.repoFullName &&
                  rel.tag_name === existingTask.tagName,
              )
            : undefined;
          if (matchingRelease) {
            resolved = await resolveExpectedSha256DetailsForAsset(
              matchingRelease,
              { name: existingTask.fileName },
              { authToken: state.githubToken },
            );
          }
        }

        if (!resolved || (!resolved.expectedSha256 && resolved.fetchFailed)) {
          toast(t('desktopDownloads.checksum-reverify-failed'), 'error');
          return { success: false as const };
        }

        const updated = await bridge.updateChecksum(taskId, {
          expectedSha256: resolved.expectedSha256 ?? null,
          checksumFetchFailed: resolved.fetchFailed,
        });
        if (!updated.success) {
          toast(t('desktopDownloads.checksum-reverify-failed'), 'error');
          return updated;
        }
        if (updated.task.checksumStatus === 'verified') {
          toast(t('desktopDownloads.checksum-reverify-verified'), 'success');
        } else if (updated.task.checksumStatus === 'mismatch') {
          toast(t('desktopDownloads.checksum-reverify-mismatch'), 'error');
        }
        return updated;
      } catch {
        toast(t('desktopDownloads.checksum-reverify-failed'), 'error');
        return { success: false as const };
      } finally {
        setReverifyingTaskIds((prev) => {
          if (!prev.has(taskId)) return prev;
          const next = new Set(prev);
          next.delete(taskId);
          return next;
        });
      }
    },
    [t, toast],
  );

  const clearCompleted = useCallback(async () => {
    const bridge = getElectronDownloadsBridge();
    if (!bridge) return;
    await bridge.clearCompleted();
  }, []);

  const revealInFolder = useCallback(
    async (taskId: string) => {
      const bridge = getElectronDownloadsBridge();
      if (!bridge) return;
      const result = await bridge.revealInFolder(taskId);
      if (!result.success) {
        const errorCode = result.errorCode ?? result.code;
        toast(
          errorCode === 'FILE_NOT_FOUND'
            ? t('desktopDownloads.file-not-found')
            : errorCode
              ? formatDesktopDownloadError(errorCode, null, result.error, t)
              : result.error || t('desktopDownloads.reveal-failed'),
          'error',
        );
      }
    },
    [t, toast],
  );

  return {
    supported,
    tasks,
    tasksByKey,
    preparingKeys,
    reverifyingTaskIds,
    activeCount,
    startDownload,
    prepareAndStartDownload,
    cancelPreparing,
    skipChecksumAndStart,
    cancelDownload,
    retryDownload,
    reverifyDownloadChecksum,
    clearCompleted,
    revealInFolder,
  };
}

export type ReleaseArtifactSummaryState = {
  status: 'idle' | 'loading' | 'done' | 'error';
  content?: string;
  error?: string;
  errorInfo?: ReleaseSummaryErrorInfo;
  fromCache?: boolean;
  cachedAt?: number;
  model?: string;
  retryForce?: boolean;
};

export type RpcDownloadState = 'idle' | 'sending' | 'sent';

export interface RpcDownloadLink {
  url: string;
  name: string;
  updatedAt?: string;
}

// 同一资产更新后 URL 不变但 updatedAt 会变，key 带上版本，
// 否则旧版本的"已发送 ✓"会错误地残留在新版本上。
export const computeRpcDownloadKey = (link: { url: string; updatedAt?: string }): string =>
  `${link.url}@${link.updatedAt ?? ''}`;

export interface ReleaseRangeSummaryRequest {
  repoFullName: string;
  fromTag: string;
  toTag: string;
  versionCount: number;
  combinedChangelog: string;
  breakingChanges: string[];
}

export const computeReleaseRangeSummaryKey = (
  repoFullName: string,
  fromTag: string,
  toTag: string,
): string => `${repoFullName}:${fromTag}->${toTag}`;

export interface ReleaseArtifactActions {
  summaries: Record<number, ReleaseArtifactSummaryState>;
  rangeSummaries: Record<string, ReleaseArtifactSummaryState>;
  rpcDownloadStates: Record<string, RpcDownloadState>;
  sendRpcDownload: (link: RpcDownloadLink) => Promise<void>;
  generateSummary: (release: Release, options?: { force?: boolean }) => Promise<void>;
  generateRangeSummary: (
    request: ReleaseRangeSummaryRequest,
    options?: { force?: boolean },
  ) => Promise<void>;
  cancelSummaryRequests: () => void;
  /** 清空 summaries 与 RPC 发送状态（sheet 在 loadReleases 时重置，原为其本地 state 置空）。 */
  reset: () => void;
  aiConfigStatus?: AIConfigStatus;
}

/**
 * 仓库分组折叠会卸载 ReleaseCard。把 hook 状态提升到分组级并经 context 共享，
 * 折叠期间在途的 AI 总结/已发送状态不会随卡片卸载丢失；直接渲染卡片时仍用自身 hook。
 */
export const ReleaseArtifactActionsContext = createContext<ReleaseArtifactActions | null>(null);

/**
 * Release 资产动作（RPC 发送 + AI 总结），规范语义取自 ReleaseCard 版本；
 * useRepositoryReleaseSheet 委托本 hook（ADR 0001：同一逻辑不允许第三份拷贝）。
 */
export const useReleaseArtifactActions = (): ReleaseArtifactActions => {
  const { language, backendApiSecret, aiConfigs, activeAIConfig, aiCacheSettings } = useAppStore(
    useShallow((state) => ({
      language: state.language,
      backendApiSecret: state.backendApiSecret,
      aiConfigs: state.aiConfigs,
      activeAIConfig: state.activeAIConfig,
      aiCacheSettings: state.aiCacheSettings ?? DEFAULT_AI_CACHE_SETTINGS,
    })),
  );
  const { toast } = useDialog();
  const t = useT('app');
  const formatUserFacingError = useUserFacingError();

  const [summaries, setSummaries] = useState<Record<number, ReleaseArtifactSummaryState>>({});
  const [rangeSummaries, setRangeSummaries] = useState<Record<string, ReleaseArtifactSummaryState>>(
    {},
  );
  // 渲染态用 useState Record 取代原 ReleaseCard 的 refs + forceUpdate（渲染等价）；
  // 同步镜像 ref 保留原 ref 的同步短路语义：同一事件循环内的快速连点不会被
  // setState 的异步批处理放过，避免重复发送。
  const rpcDownloadStatesRef = useRef<Record<string, RpcDownloadState>>({});
  const [rpcDownloadStates, setRpcDownloadStates] = useState<Record<string, RpcDownloadState>>({});
  const applyRpcDownloadState = useCallback((key: string, state: RpcDownloadState) => {
    rpcDownloadStatesRef.current = { ...rpcDownloadStatesRef.current, [key]: state };
    setRpcDownloadStates(rpcDownloadStatesRef.current);
  }, []);

  const summaryAbortRefs = useRef<Record<number, AbortController | undefined>>({});
  const rangeSummaryAbortRefs = useRef<Record<string, AbortController | undefined>>({});
  const rangeSummaryCacheRef = useRef<
    Map<string, { content: string; cachedAt: number; model: string }>
  >(new Map());

  const cancelSummaryRequests = useCallback(() => {
    Object.values(summaryAbortRefs.current).forEach((controller) => controller?.abort());
    summaryAbortRefs.current = {};
    Object.values(rangeSummaryAbortRefs.current).forEach((controller) => controller?.abort());
    rangeSummaryAbortRefs.current = {};
  }, []);

  useEffect(() => cancelSummaryRequests, [cancelSummaryRequests]);

  useEffect(() => {
    return releaseSummaryCacheStorage.subscribe((event) => {
      if (event.type !== 'clear') return;
      setSummaries((previous) => {
        const next: Record<number, ReleaseArtifactSummaryState> = {};
        let changed = false;
        for (const [idStr, entry] of Object.entries(previous)) {
          if (entry.status === 'loading') {
            next[Number(idStr)] = entry;
          } else {
            changed = true;
          }
        }
        return changed ? next : previous;
      });
    });
  }, []);

  const previousLanguageRef = useRef(language);
  useEffect(() => {
    if (previousLanguageRef.current === language) return;
    previousLanguageRef.current = language;
    cancelSummaryRequests();
    setSummaries({});
    setRangeSummaries({});
  }, [language, cancelSummaryRequests]);

  const reset = useCallback(() => {
    // 先取消进行中的总结请求再清空：否则刷新（sheet 的 loadReleases）后，
    // 迟到的完成会回写旧结果到刚清空的状态里。
    cancelSummaryRequests();
    setSummaries({});
    setRangeSummaries({});
    rpcDownloadStatesRef.current = {};
    setRpcDownloadStates({});
  }, [cancelSummaryRequests]);

  const sendRpcDownload = useCallback(
    async (link: RpcDownloadLink) => {
      const key = computeRpcDownloadKey(link);
      // 仅在发送进行中时短路，允许发送完成后再次点击重新发送
      if (rpcDownloadStatesRef.current[key] === 'sending') return;

      // 重试开始即清除旧的成功态：若本次失败/异常，行内不得残留 ✓，
      // 否则卡片会把失败的重试报告成成功。
      applyRpcDownloadState(key, 'sending');
      try {
        const result = await sendToRpcDownload(link.url, link.name, backendApiSecret || undefined);
        if (result.success) {
          applyRpcDownloadState(key, 'sent');
          toast(t('useReleaseArtifactActions.sent-to-remote-downloader'), 'success');
        } else {
          applyRpcDownloadState(key, 'idle');
          const formatted = formatRpcDownloadError(result, t);
          toast(
            formatted.message,
            'error',
            formatted.suggestOpenNetworkSettings
              ? {
                  action: {
                    label: t('services:rpcDownloadError.open-network-settings'),
                    onClick: () => navigateToSettingsTab('network'),
                  },
                }
              : undefined,
          );
        }
      } catch (err) {
        applyRpcDownloadState(key, 'idle');
        const formatted = formatRpcDownloadError(
          {
            error: err instanceof Error ? err.message : undefined,
            errorCode: 'service_unreachable',
          },
          t,
        );
        toast(formatted.message, 'error', {
          action: {
            label: t('services:rpcDownloadError.open-network-settings'),
            onClick: () => navigateToSettingsTab('network'),
          },
        });
      }
    },
    [applyRpcDownloadState, backendApiSecret, t, toast],
  );

  const generateSummary = useCallback(
    async (release: Release, options?: { force?: boolean }) => {
      const force = options?.force === true;
      const existing = summaries[release.id];
      // 前置守卫：loading 中不重跑；非 force 时已有结论也不重跑。
      if (existing?.status === 'loading') return;
      if (!force && existing?.status === 'done' && existing.content) return;

      // 若上次是强制重新生成失败，保留绕过缓存意图，使错误面板的「重试」按钮
      // （调用无参 onGenerateSummary）不会误命中旧缓存而跳过 AI 请求。
      const shouldBypassCache =
        force || (existing?.status === 'error' && existing.retryForce === true);

      // 同步门卫：loading 守卫读的是渲染快照，同一事件循环内的连续调用（双击/重复
      // 触发）拿到的还是旧快照、会双双通过；summaryAbortRefs 同步更新，可挡住并发
      // 双请求（包括异步缓存查询期间的重复点击）。
      if (summaryAbortRefs.current[release.id]) return;

      const controller = new AbortController();
      summaryAbortRefs.current[release.id] = controller;

      const cachePolicy =
        aiCacheSettings?.releaseSummary ?? DEFAULT_AI_CACHE_SETTINGS.releaseSummary;
      const bodyText = release.body || '';
      const bodyHash = hashReleaseBody(bodyText);

      try {
        if (!shouldBypassCache && cachePolicy.enabled) {
          try {
            const cached = await releaseSummaryCacheStorage.get(
              release.id,
              language,
              bodyHash,
              cachePolicy.retentionDays,
            );
            if (controller.signal.aborted) return;
            if (cached) {
              setSummaries((previous) => ({
                ...previous,
                [release.id]: {
                  status: 'done',
                  content: cached.content,
                  fromCache: true,
                  cachedAt: cached.updatedAt,
                  model: cached.model,
                },
              }));
              return;
            }
          } catch (cacheReadError) {
            if (controller.signal.aborted) return;
            console.warn(
              '[useReleaseArtifactActions] Failed to read release summary cache:',
              cacheReadError,
            );
          }
        }

        // 在进入 loading 态之前校验 activeConfig：force 重新生成时若缺少配置，
        // 只弹错而不擦除当前已展示的总结。
        const activeConfig = requireActiveAIConfig({
          aiConfigs,
          activeAIConfig,
          toast,
          language,
        });
        if (!activeConfig) {
          return;
        }

        const config = activeConfig;
        setSummaries((previous) => ({ ...previous, [release.id]: { status: 'loading' } }));

        const aiService = new AIService(config, language);
        const content = await aiService.analyzeReleaseSummary(
          bodyText,
          {
            repoName: release.repository.full_name,
            tagName: release.tag_name,
            releaseName:
              release.name && release.name !== release.tag_name ? release.name : undefined,
          },
          controller.signal,
        );
        // 对齐原 sheet 的 post-await 守卫：服务不响应 signal 而迟到 resolve 时
        // （如 reset()/unmount 之后），丢弃过期结果，不得回写刚清空的状态。
        if (controller.signal.aborted) return;

        let cachedAt = Date.now();
        if (cachePolicy.enabled) {
          try {
            const saved = await releaseSummaryCacheStorage.set({
              releaseId: release.id,
              repoFullName: release.repository.full_name,
              tagName: release.tag_name,
              language,
              bodyHash,
              content,
              model: config.model,
              configName: config.name,
            });
            cachedAt = saved.updatedAt;
          } catch (cacheWriteError) {
            console.warn(
              '[useReleaseArtifactActions] Failed to persist release summary cache:',
              cacheWriteError,
            );
          }
          if (controller.signal.aborted) return;
        }

        setSummaries((previous) => ({
          ...previous,
          [release.id]: {
            status: 'done',
            content,
            fromCache: false,
            cachedAt,
            model: config.model,
          },
        }));
      } catch (error) {
        // 主动取消（卸载/重置/语言切换）时静默处理，不更新状态、不弹错误；
        // 失败时不删除存储中已有的旧缓存条目。
        if ((error instanceof Error && error.name === 'AbortError') || controller.signal.aborted) {
          return;
        }
        logger.error('ai', 'Release summary generation failed', error);
        const message = formatUserFacingError(error);
        const errorInfo = classifyReleaseSummaryError(error);
        setSummaries((previous) => ({
          ...previous,
          [release.id]: {
            status: 'error',
            error: message,
            errorInfo,
            ...(shouldBypassCache ? { retryForce: true } : {}),
          },
        }));
        toast(t('useReleaseArtifactActions.summary-failed-message', { message: message }), 'error');
      } finally {
        if (summaryAbortRefs.current[release.id] === controller) {
          delete summaryAbortRefs.current[release.id];
        }
      }
    },
    [
      activeAIConfig,
      aiCacheSettings,
      aiConfigs,
      formatUserFacingError,
      language,
      summaries,
      toast,
      t,
    ],
  );

  const generateRangeSummary = useCallback(
    async (request: ReleaseRangeSummaryRequest, options?: { force?: boolean }) => {
      const force = options?.force === true;
      const rangeKey = computeReleaseRangeSummaryKey(
        request.repoFullName,
        request.fromTag,
        request.toTag,
      );
      const cacheKey = `${rangeKey}:${language}:${hashReleaseBody(request.combinedChangelog)}`;
      const existing = rangeSummaries[rangeKey];
      if (existing?.status === 'loading') return;
      if (!force && existing?.status === 'done' && existing.content) return;

      const shouldBypassCache =
        force || (existing?.status === 'error' && existing.retryForce === true);
      if (rangeSummaryAbortRefs.current[rangeKey]) return;

      if (!shouldBypassCache) {
        const cached = rangeSummaryCacheRef.current.get(cacheKey);
        if (cached) {
          setRangeSummaries((previous) => ({
            ...previous,
            [rangeKey]: {
              status: 'done',
              content: cached.content,
              fromCache: true,
              cachedAt: cached.cachedAt,
              model: cached.model,
            },
          }));
          return;
        }
      }

      const activeConfig = requireActiveAIConfig({
        aiConfigs,
        activeAIConfig,
        toast,
        language,
      });
      if (!activeConfig) return;

      const controller = new AbortController();
      rangeSummaryAbortRefs.current[rangeKey] = controller;
      setRangeSummaries((previous) => ({ ...previous, [rangeKey]: { status: 'loading' } }));

      try {
        const aiService = new AIService(activeConfig, language);
        const content = await aiService.analyzeReleaseRangeSummary(
          request.combinedChangelog,
          {
            repoName: request.repoFullName,
            fromTag: request.fromTag,
            toTag: request.toTag,
            versionCount: request.versionCount,
            breakingChanges: request.breakingChanges,
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;

        const cachedAt = Date.now();
        rangeSummaryCacheRef.current.set(cacheKey, {
          content,
          cachedAt,
          model: activeConfig.model,
        });
        setRangeSummaries((previous) => ({
          ...previous,
          [rangeKey]: {
            status: 'done',
            content,
            fromCache: false,
            cachedAt,
            model: activeConfig.model,
          },
        }));
      } catch (error) {
        if ((error instanceof Error && error.name === 'AbortError') || controller.signal.aborted) {
          return;
        }
        logger.error('ai', 'Release range summary generation failed', error);
        const message = formatUserFacingError(error);
        const errorInfo = classifyReleaseSummaryError(error);
        setRangeSummaries((previous) => ({
          ...previous,
          [rangeKey]: {
            status: 'error',
            error: message,
            errorInfo,
            ...(shouldBypassCache ? { retryForce: true } : {}),
          },
        }));
        toast(t('useReleaseArtifactActions.summary-failed-message', { message }), 'error');
      } finally {
        if (rangeSummaryAbortRefs.current[rangeKey] === controller) {
          delete rangeSummaryAbortRefs.current[rangeKey];
        }
      }
    },
    [activeAIConfig, aiConfigs, formatUserFacingError, language, rangeSummaries, toast, t],
  );

  const aiConfigStatus = useAIConfigStatus();

  return useMemo(
    () => ({
      summaries,
      rangeSummaries,
      rpcDownloadStates,
      sendRpcDownload,
      generateSummary,
      generateRangeSummary,
      cancelSummaryRequests,
      reset,
      aiConfigStatus,
    }),
    [
      aiConfigStatus,
      summaries,
      rangeSummaries,
      rpcDownloadStates,
      sendRpcDownload,
      generateSummary,
      generateRangeSummary,
      cancelSummaryRequests,
      reset,
    ],
  );
};

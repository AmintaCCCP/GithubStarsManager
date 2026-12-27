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
import { isTrustedGitHubAuthUrl, type ReleaseAssetWithDigest } from '../utils/releaseDownloadLinks';
import {
  findChecksumManifestCandidates,
  lookupSha256InChecksumText,
  resolveSyncExpectedSha256,
} from '../features/releases/application/releaseChecksumParser';

export type DesktopDownloadStatus = 'downloading' | 'completed' | 'failed' | 'canceled';
export type DesktopChecksumStatus = 'verified' | 'mismatch' | 'unverified';

const CHECKSUM_FILE_MAX_BYTES = 512 * 1024;
const CHECKSUM_FETCH_TIMEOUT_MS = 5000;
const MAX_CHECKSUM_MANIFEST_FETCHES = 5;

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
  promptSaveDialog?: boolean;
}

/**
 * 按优先级自动解析 Release 资产的期望 SHA-256：
 * 1. GitHub 资产原生 `digest` 字段；
 * 2. Release `body` 正文中的内联哈希；
 * 3. 同版本 `.sha256` / `SHA256SUMS` / `checksums.txt` 校验文件（限 <= 512 KB 与 5 秒超时，失败静默降级）。
 */
export async function resolveExpectedSha256ForAsset(
  release: Release | undefined,
  target: { name: string; assetId?: number; digest?: string | null },
  options?: { authToken?: string | null },
): Promise<string | undefined> {
  if (!release) {
    const syncOnly = resolveSyncExpectedSha256(
      { name: target.name, digest: target.digest },
      undefined,
    );
    return syncOnly?.sha256;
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
  if (syncMatch) return syncMatch.sha256;

  const candidates = findChecksumManifestCandidates(releaseAssets, target.name);
  if (candidates.length === 0) return undefined;

  for (const candidate of candidates.slice(0, MAX_CHECKSUM_MANIFEST_FETCHES)) {
    if (candidate.asset.size > CHECKSUM_FILE_MAX_BYTES) continue;
    const downloadUrl = candidate.asset.browser_download_url;
    if (!downloadUrl) continue;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), CHECKSUM_FETCH_TIMEOUT_MS);
    try {
      const headers: Record<string, string> = {};
      if (options?.authToken && isTrustedGitHubAuthUrl(downloadUrl)) {
        headers.Authorization = `Bearer ${options.authToken}`;
      }
      const response = await fetch(downloadUrl, {
        signal: controller.signal,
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

      const found = lookupSha256InChecksumText(text, target.name, candidate.isDedicatedFile);
      if (found) return found;
    } catch {
      // 拉取校验文件失败时安全降级为 unverified，绝不阻塞主下载链路
    } finally {
      clearTimeout(timeoutId);
    }
  }

  return undefined;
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
}

interface ElectronDownloadsBridge {
  start: (
    request: DesktopDownloadStartRequest,
  ) => Promise<
    | { success: true; task: DesktopDownloadTask }
    | { success: false; canceled?: boolean; error?: string }
  >;
  cancel: (taskId: string) => Promise<{ success: boolean; error?: string }>;
  retry: (
    taskId: string,
  ) => Promise<{ success: true; task: DesktopDownloadTask } | { success: false; error?: string }>;
  list: () => Promise<DesktopDownloadTask[]>;
  clearCompleted: () => Promise<{ success: boolean; removed: number }>;
  revealInFolder: (taskId: string) => Promise<{ success: boolean; code?: string; error?: string }>;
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
let desktopDownloadTasks: DesktopDownloadTask[] = EMPTY_DESKTOP_DOWNLOADS;
const desktopDownloadListeners = new Set<() => void>();
let desktopDownloadUnsubscribe: (() => void) | null = null;
let desktopDownloadHydratedBridge: ElectronDownloadsBridge | null = null;

function emitDesktopDownloads(next: DesktopDownloadTask[]) {
  desktopDownloadTasks = next;
  for (const listener of desktopDownloadListeners) listener();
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

export function resetDesktopDownloadsForTests() {
  desktopDownloadUnsubscribe?.();
  desktopDownloadUnsubscribe = null;
  desktopDownloadHydratedBridge = null;
  desktopDownloadTasks = EMPTY_DESKTOP_DOWNLOADS;
  for (const listener of desktopDownloadListeners) listener();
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
      const result = await bridge.start(request);
      if (!result.success && !result.canceled) {
        toast(result.error || t('desktopDownloads.start-failed'), 'error');
      }
      return result;
    },
    [t, toast],
  );

  const cancelDownload = useCallback(async (taskId: string) => {
    const bridge = getElectronDownloadsBridge();
    if (!bridge) return;
    await bridge.cancel(taskId);
  }, []);

  const retryDownload = useCallback(
    async (taskId: string) => {
      const bridge = getElectronDownloadsBridge();
      if (!bridge) return;
      const result = await bridge.retry(taskId);
      if (!result.success) {
        toast(result.error || t('desktopDownloads.retry-failed'), 'error');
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
        toast(
          result.code === 'FILE_NOT_FOUND'
            ? t('desktopDownloads.file-not-found')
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
    activeCount,
    startDownload,
    cancelDownload,
    retryDownload,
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
        const message = error instanceof Error ? error.message : String(error);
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
    [activeAIConfig, aiCacheSettings, aiConfigs, language, summaries, toast, t],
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
        const message = error instanceof Error ? error.message : String(error);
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
    [activeAIConfig, aiConfigs, language, rangeSummaries, toast, t],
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

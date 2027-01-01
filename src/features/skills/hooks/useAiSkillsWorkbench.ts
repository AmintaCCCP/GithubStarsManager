import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../../../store/useAppStore';
import { isElectron } from '../../../services/electronProxy';
import {
  analyzeSkillWithAi,
  computeSkillContentFingerprint,
  loadCachedRemoteSkills,
  loadProbeSessionCheckpoint,
  loadRemoteSkillFiles,
  loadRemoteSkillSingleFile,
  loadSkillAiAnalyses,
  probeStarredRepositoriesForSkills,
  runDeepSkillsCacheCleanup,
  runSkillsStorageAutoCleanup,
  saveProbeSessionCheckpoint,
  SKILL_AI_PROMPT_VERSION,
  starSkillSourceRepo,
} from '../../../services/skillsService';
import {
  collectAvailableSkillTags,
  filterUnifiedSkills,
  reconcileSkills,
} from '../application/skillsEngine';
import { isAbortError } from '../../../utils/abortUtils';
import { useDialog } from '../../../hooks/useDialog';
import { useT } from '../../../i18n/useT';
import type {
  LocalDiscoveredSkill,
  RemoteDiscoveredSkill,
  SkillAiAnalysis,
  SkillFileEntry,
  SkillProbeProgress,
  SkillProbeStatus,
  SkillSyncStatus,
  UnifiedSkillItem,
} from '../../../types/aiSkills';
import type {
  ElectronLocalSkillEntry,
  ElectronSkillBackupEntry,
  ElectronSkillMutationTarget,
  ElectronSkillTargetDir,
} from '../../../types/electron-desktop-extensions';

const SCOPE_LABELS: Record<ElectronLocalSkillEntry['scope'], string> = {
  claude: 'Claude Code (~/.claude/skills)',
  codex: 'Codex (~/.codex/skills)',
  cursor: 'Cursor (~/.cursor)',
  windsurf: 'Windsurf (~/.codeium/windsurf/skills)',
  agents: 'Agents (~/.agents/skills)',
  workspace: 'Workspace',
};

const BATCH_CHECKPOINT_STORAGE_KEY = 'gsm:ai-skills-batch-progress:v1';
const BATCH_CONCURRENCY = 2;

export interface BatchAnalysisCheckpoint {
  pendingIds: string[];
  failedIds: string[];
  total: number;
  completed: number;
  language: string;
}

function loadBatchCheckpoint(): BatchAnalysisCheckpoint | null {
  try {
    const raw = localStorage.getItem(BATCH_CHECKPOINT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<BatchAnalysisCheckpoint> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (!Array.isArray(parsed.pendingIds) || typeof parsed.total !== 'number') return null;
    if (!Number.isFinite(parsed.total) || parsed.total <= 0) return null;
    const pendingIds = Array.from(
      new Set(
        parsed.pendingIds.filter(
          (id): id is string => typeof id === 'string' && id.trim().length > 0,
        ),
      ),
    );
    if (pendingIds.length === 0) return null;
    const failedIds = Array.isArray(parsed.failedIds)
      ? Array.from(
          new Set(
            parsed.failedIds.filter(
              (id): id is string => typeof id === 'string' && id.trim().length > 0,
            ),
          ),
        )
      : [];
    const completedRaw = typeof parsed.completed === 'number' ? parsed.completed : 0;
    const total = Math.max(pendingIds.length, Math.floor(parsed.total));
    const completed = Number.isFinite(completedRaw)
      ? Math.min(total, Math.max(0, Math.floor(completedRaw)))
      : 0;
    return {
      pendingIds,
      failedIds,
      total,
      completed,
      language: typeof parsed.language === 'string' ? parsed.language.trim() : '',
    };
  } catch {
    return null;
  }
}

function saveBatchCheckpoint(checkpoint: BatchAnalysisCheckpoint | null): void {
  try {
    if (!checkpoint) {
      localStorage.removeItem(BATCH_CHECKPOINT_STORAGE_KEY);
    } else {
      localStorage.setItem(BATCH_CHECKPOINT_STORAGE_KEY, JSON.stringify(checkpoint));
    }
  } catch {
    // Ignore storage quota errors
  }
}

function needsIncrementalAnalysis(skill: UnifiedSkillItem, language: string): boolean {
  const existing = skill.aiAnalysis;
  if (!existing) return true;
  if (existing.language !== language) return true;
  if (existing.promptVersion !== SKILL_AI_PROMPT_VERSION) return true;
  if (existing.contentHash) {
    const currentHash = computeSkillContentFingerprint(skill);
    if (existing.contentHash !== currentHash) return true;
  }
  return false;
}

function mapElectronSkillToLocal(entry: ElectronLocalSkillEntry): LocalDiscoveredSkill {
  const dirPath = entry.filePath.replace(/[\\/][^\\/]+$/, '') || entry.rootDir;
  const slug =
    entry.name
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '') || entry.id;
  return {
    id: entry.id,
    name: entry.name,
    slug,
    description: entry.description || '',
    rootId: entry.scope,
    rootLabel: SCOPE_LABELS[entry.scope] || entry.scope,
    rootDir: entry.rootDir,
    dirPath,
    entryFilePath: entry.filePath,
    entryFileName: entry.fileName,
    contentHash: entry.contentHash,
    content: entry.content,
    isManaged: entry.managed,
    isReadOnly: entry.scope === 'workspace',
    isSymlink: entry.isSymlink,
    canonicalPath: entry.canonicalPath,
    enabled: entry.enabled !== false,
    disabledId: entry.disabledId,
    disabledAt: entry.disabledAt,
    originalDir: entry.originalDir,
    files: [entry.relativePath],
    meta: entry.sourceRepo
      ? {
          source_repo: entry.sourceRepo,
          source_path: entry.sourcePath,
          remote_sha: entry.remoteSha,
          content_hash: entry.baseContentHash || entry.contentHash,
        }
      : null,
    updatedAt: entry.updatedAt,
  };
}

export function useAiSkillsWorkbench() {
  const t = useT('app');
  const { toast, confirm } = useDialog();
  const tRef = useRef(t);
  tRef.current = t;
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const isDesktop = isElectron() && Boolean(window.electronAPI?.skills);

  const { repositories, githubToken, language, aiConfigs, activeAIConfig } = useAppStore(
    useShallow((state) => ({
      repositories: state.repositories,
      githubToken: state.githubToken,
      language: state.language,
      aiConfigs: state.aiConfigs,
      activeAIConfig: state.activeAIConfig,
    })),
  );

  const activeAiConfig = useMemo(() => {
    if (!aiConfigs || aiConfigs.length === 0) return null;
    return aiConfigs.find((c) => c.id === activeAIConfig) ?? aiConfigs[0] ?? null;
  }, [aiConfigs, activeAIConfig]);

  const [localSkills, setLocalSkills] = useState<LocalDiscoveredSkill[]>([]);
  const [workspaceSkills, setWorkspaceSkills] = useState<LocalDiscoveredSkill[]>([]);
  const [workspaceDir, setWorkspaceDir] = useState<string | null>(null);
  const [roots, setRoots] = useState<ElectronSkillTargetDir[]>([]);
  const [remoteSkills, setRemoteSkills] = useState<RemoteDiscoveredSkill[]>(() =>
    loadCachedRemoteSkills(),
  );
  const [aiAnalyses, setAiAnalyses] = useState<Record<string, SkillAiAnalysis>>(() =>
    loadSkillAiAnalyses(),
  );

  const [scanningLocal, setScanningLocal] = useState(false);
  const [scanningWorkspace, setScanningWorkspace] = useState(false);
  const [localScanReady, setLocalScanReady] = useState(!isDesktop);
  const [probingRemote, setProbingRemote] = useState(false);
  const [probeStatus, setProbeStatus] = useState<SkillProbeStatus>(() => {
    const saved = loadProbeSessionCheckpoint();
    return saved?.paused ? 'paused' : 'idle';
  });
  const [probeProgress, setProbeProgress] = useState<SkillProbeProgress | null>(() => {
    const saved = loadProbeSessionCheckpoint();
    if (!saved?.paused) return null;
    return {
      completed: saved.completed,
      total: saved.total,
      skipped: saved.skipped,
      discovered: saved.discoveredCount,
      repoFullName: '',
      status: 'paused',
    };
  });
  const [batchOperating, setBatchOperating] = useState(false);
  const [togglingAgentKey, setTogglingAgentKey] = useState<string | null>(null);
  const [analyzingSkillIds, setAnalyzingSkillIds] = useState<Set<string>>(new Set());
  const [batchAnalyzing, setBatchAnalyzing] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{
    completed: number;
    total: number;
    failedIds: string[];
    interrupted?: boolean;
  } | null>(null);
  const [syncingSkillId, setSyncingSkillId] = useState<string | null>(null);
  const [rollingBackSlug, setRollingBackSlug] = useState<string | null>(null);
  const [starringRepo, setStarringRepo] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<'all' | SkillSyncStatus>('all');
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const [selectedSkillId, setSelectedSkillId] = useState<string | null>(null);
  const [previewFiles, setPreviewFiles] = useState<SkillFileEntry[]>([]);
  const [localEntryContent, setLocalEntryContent] = useState<string>('');
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [backups, setBackups] = useState<ElectronSkillBackupEntry[]>([]);
  const [allBackups, setAllBackups] = useState<ElectronSkillBackupEntry[]>([]);
  const [loadingBackups, setLoadingBackups] = useState(false);
  const [rollingBackBackupId, setRollingBackBackupId] = useState<string | null>(null);
  const [scenariosCleanupSeq, setScenariosCleanupSeq] = useState(0);

  const probeAbortRef = useRef<AbortController | null>(null);
  const probePausedRef = useRef(false);
  const probeStoppedRef = useRef(false);
  const probeRequestSeqRef = useRef(0);
  const previewAbortRef = useRef<AbortController | null>(null);
  const previewRequestSeqRef = useRef(0);
  const previewFilesSkillIdRef = useRef<string | null>(null);
  const scanRequestSeqRef = useRef(0);
  const workspaceScanSeqRef = useRef(0);
  const scanningWorkspaceRef = useRef(false);
  const backupsRequestSeqRef = useRef(0);
  // Snapshot ids already handed to an undo (double-click on the toast action
  // must not re-restore and report spurious TARGET_EXISTS conflicts).
  const undoConsumedSnapshotIdsRef = useRef<Set<string>>(new Set());
  const analyzeSeqRef = useRef(new Map<string, number>());
  const manualAnalyzeAbortRef = useRef(new Map<string, AbortController>());
  const batchAbortRef = useRef<AbortController | null>(null);
  const batchResumeAttemptedRef = useRef(false);
  const autoCleanupRanRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    if (autoCleanupRanRef.current) return;
    autoCleanupRanRef.current = true;
    const res = runSkillsStorageAutoCleanup();
    if (res.ran && res.summary.totalCleaned > 0) {
      setRemoteSkills(res.cleanedRemoteSkills);
      setAiAnalyses(res.cleanedAiAnalyses);
      if (res.summary.removedScenarioRefs > 0 || res.summary.removedDuplicateScenarios > 0) {
        setScenariosCleanupSeq((seq) => seq + 1);
      }
      toast(
        t('aiSkills.auto-cleanup-toast', {
          count: res.summary.totalCleaned,
        }),
        'info',
      );
    }
  }, [t, toast]);

  useEffect(() => {
    mountedRef.current = true;
    const manualControllers = manualAnalyzeAbortRef.current;
    return () => {
      mountedRef.current = false;
      probeAbortRef.current?.abort();
      probeAbortRef.current = null;
      previewAbortRef.current?.abort();
      previewAbortRef.current = null;
      for (const controller of manualControllers.values()) {
        controller.abort();
      }
      manualControllers.clear();
      batchAbortRef.current?.abort();
      batchAbortRef.current = null;
    };
  }, []);

  const scanLocal = useCallback(
    async (options?: { showToast?: boolean }) => {
      if (!isDesktop || !window.electronAPI?.skills) {
        setLocalScanReady(true);
        return;
      }
      const startedAt = Date.now();
      const requestSeq = ++scanRequestSeqRef.current;
      const isCurrent = () => requestSeq === scanRequestSeqRef.current && mountedRef.current;
      setScanningLocal(true);
      try {
        const [scanRes, targetsRes] = await Promise.all([
          window.electronAPI.skills.scanLocal(
            workspaceDir ? { workspaceRoots: [workspaceDir] } : undefined,
          ),
          window.electronAPI.skills.getTargets(),
        ]);
        if (!isCurrent()) return;
        if (scanRes.ok) {
          const mapped = (scanRes.skills ?? []).map(mapElectronSkillToLocal);
          const localOnly = mapped.filter((s) => s.rootId !== 'workspace');
          const wsOnly = mapped.filter((s) => s.rootId === 'workspace');
          setLocalSkills(localOnly);
          setWorkspaceSkills(wsOnly);
          if (options?.showToast) {
            const elapsedMs = Math.max(1, Date.now() - startedAt);
            toastRef.current(
              tRef.current('aiSkills.scan-local-complete', {
                count: localOnly.length,
                ms: elapsedMs,
              }),
              'success',
            );
          }
        }
        if (targetsRes.ok && Array.isArray(targetsRes.targets)) {
          setRoots(targetsRes.targets);
        }
      } catch (error) {
        console.error('Failed to scan local skills:', error);
        if (options?.showToast) {
          toastRef.current(tRef.current('aiSkills.scan-local-failed'), 'error');
        }
      } finally {
        if (isCurrent()) {
          setScanningLocal(false);
          setLocalScanReady(true);
        }
      }
    },
    [isDesktop, workspaceDir],
  );

  const loadAllBackups = useCallback(async () => {
    if (!isDesktop || !window.electronAPI?.skills?.listBackups) return;
    const seq = ++backupsRequestSeqRef.current;
    setLoadingBackups(true);
    try {
      const res = await window.electronAPI.skills.listBackups();
      if (seq !== backupsRequestSeqRef.current || !mountedRef.current) return;
      if (res.ok && Array.isArray(res.backups)) {
        setAllBackups(res.backups);
      }
    } catch (error) {
      if (seq === backupsRequestSeqRef.current && mountedRef.current) {
        console.error('Failed to list skill backups:', error);
      }
    } finally {
      if (seq === backupsRequestSeqRef.current && mountedRef.current) {
        setLoadingBackups(false);
      }
    }
  }, [isDesktop]);

  useEffect(() => {
    if (isDesktop) {
      void scanLocal();
    }
  }, [isDesktop, scanLocal]);

  useEffect(() => {
    if (!isDesktop || typeof window === 'undefined') return;
    const handleLocalChanged = () => {
      void scanLocal();
      void loadAllBackups();
    };
    window.addEventListener('gsm:skills-local-changed', handleLocalChanged);
    return () => {
      window.removeEventListener('gsm:skills-local-changed', handleLocalChanged);
    };
  }, [isDesktop, loadAllBackups, scanLocal]);

  const scanWorkspace = useCallback(async () => {
    if (!isDesktop || !window.electronAPI?.skills || scanningWorkspaceRef.current) return;
    scanningWorkspaceRef.current = true;
    const seq = ++workspaceScanSeqRef.current;
    const isCurrent = () => seq === workspaceScanSeqRef.current && mountedRef.current;
    setScanningWorkspace(true);
    try {
      const picked = await window.electronAPI.localApps?.selectPath('directory');
      if (!isCurrent()) return;
      if (!picked?.ok || !picked.filePath) return;
      setWorkspaceDir(picked.filePath);
      const res = await window.electronAPI.skills.scanLocal({
        workspaceRoots: [picked.filePath],
      });
      if (!isCurrent()) return;
      if (res.ok) {
        const ws = (res.skills ?? [])
          .map(mapElectronSkillToLocal)
          .filter((s) => s.rootId === 'workspace');
        setWorkspaceSkills(ws);
        toast(t('aiSkills.workspace-scan-complete', { count: ws.length }), 'success');
      } else {
        toast(res.error || t('aiSkills.workspace-scan-failed'), 'error');
      }
    } catch (error) {
      if (!isCurrent()) return;
      console.error('Failed to scan workspace skills:', error);
      toast(t('aiSkills.workspace-scan-failed'), 'error');
    } finally {
      if (seq === workspaceScanSeqRef.current) {
        scanningWorkspaceRef.current = false;
        if (mountedRef.current) {
          setScanningWorkspace(false);
        }
      }
    }
  }, [isDesktop, t, toast]);

  const probeRemote = useCallback(
    async (options?: { forceFull?: boolean; resume?: boolean }) => {
      if (!githubToken) {
        toast(t('aiSkills.github-token-required'), 'error');
        return;
      }
      const startedAt = Date.now();
      probeAbortRef.current?.abort();
      const controller = new AbortController();
      probeAbortRef.current = controller;
      probePausedRef.current = false;
      probeStoppedRef.current = false;
      const requestSeq = ++probeRequestSeqRef.current;
      const isCurrent = () =>
        !controller.signal.aborted &&
        probeAbortRef.current === controller &&
        requestSeq === probeRequestSeqRef.current;
      const resumeCheckpoint = options?.resume ? loadProbeSessionCheckpoint() : null;
      if (!options?.resume) {
        saveProbeSessionCheckpoint(null);
      }
      setProbingRemote(true);
      setProbeStatus('running');
      setProbeProgress(
        resumeCheckpoint
          ? {
              completed: resumeCheckpoint.completed,
              total: resumeCheckpoint.total,
              skipped: resumeCheckpoint.skipped,
              discovered: resumeCheckpoint.discoveredCount,
              repoFullName: '',
              status: 'running',
            }
          : null,
      );
      try {
        const found = await probeStarredRepositoriesForSkills({
          repositories,
          githubToken,
          forceFull: options?.forceFull ?? resumeCheckpoint?.forceFull ?? false,
          resumeFromCheckpoint: resumeCheckpoint,
          shouldPause: () => probePausedRef.current,
          shouldStop: () => probeStoppedRef.current,
          signal: controller.signal,
          onProgress: (p) => {
            if (isCurrent()) {
              setProbeProgress(p);
            }
          },
        });
        if (!isCurrent()) return;
        setRemoteSkills(found);
        const elapsedMs = Math.max(1, Date.now() - startedAt);
        if (probeStoppedRef.current) {
          saveProbeSessionCheckpoint(null);
          setProbeStatus('idle');
          setProbeProgress(null);
          toast(t('aiSkills.probe-stopped-toast', { count: found.length }), 'info');
        } else if (probePausedRef.current && loadProbeSessionCheckpoint()) {
          setProbeStatus('paused');
          toast(t('aiSkills.probe-paused-toast', { count: found.length }), 'info');
        } else {
          setProbeStatus('idle');
          setProbeProgress(null);
          toast(
            t('aiSkills.remote-probe-complete', {
              count: found.length,
              ms: elapsedMs,
            }),
            'success',
          );
        }
      } catch (error) {
        if (isAbortError(error, controller.signal) || !isCurrent()) return;
        console.error('Failed to probe remote skills:', error);
        setProbeStatus('idle');
        setProbeProgress(null);
        toast(t('aiSkills.remote-probe-failed'), 'error');
      } finally {
        if (isCurrent()) {
          setProbingRemote(false);
        }
      }
    },
    [githubToken, repositories, t, toast],
  );

  const pauseProbe = useCallback(() => {
    if (!probingRemote) return;
    probePausedRef.current = true;
    setProbeStatus('paused');
  }, [probingRemote]);

  const resumeProbe = useCallback(() => {
    if (probingRemote) return;
    void probeRemote({ resume: true });
  }, [probeRemote, probingRemote]);

  const stopProbe = useCallback(() => {
    if (probingRemote) {
      probeStoppedRef.current = true;
      probePausedRef.current = false;
      return;
    }
    saveProbeSessionCheckpoint(null);
    setProbeStatus('idle');
    setProbeProgress(null);
    toast(t('aiSkills.probe-stopped-toast', { count: remoteSkills.length }), 'info');
  }, [probingRemote, remoteSkills.length, t, toast]);

  const cleanupInvalidCache = useCallback(() => {
    const res = runDeepSkillsCacheCleanup();
    setRemoteSkills(res.cleanedRemoteSkills);
    setAiAnalyses(res.cleanedAiAnalyses);
    if (res.summary.removedScenarioRefs > 0 || res.summary.removedDuplicateScenarios > 0) {
      setScenariosCleanupSeq((seq) => seq + 1);
    }
    setProbeStatus('idle');
    setProbeProgress(null);
    toast(
      res.summary.totalCleaned > 0
        ? t('aiSkills.cleanup-cache-cleaned', { count: res.summary.totalCleaned })
        : t('aiSkills.cleanup-cache-clean'),
      'success',
    );
    return res.summary;
  }, [t, toast]);

  const combinedLocalSkills = useMemo(
    () => [...localSkills, ...workspaceSkills],
    [localSkills, workspaceSkills],
  );

  const unifiedSkills = useMemo(
    () => reconcileSkills(combinedLocalSkills, remoteSkills, aiAnalyses),
    [combinedLocalSkills, remoteSkills, aiAnalyses],
  );

  const statusCounts = useMemo(() => {
    const counts: Record<'all' | SkillSyncStatus, number> = {
      all: unifiedSkills.length,
      update_available: 0,
      local_modified: 0,
      synced: 0,
      local_only: 0,
      remote_only: 0,
    };
    for (const item of unifiedSkills) {
      counts[item.status] += 1;
    }
    return counts;
  }, [unifiedSkills]);

  const availableTags = useMemo(() => collectAvailableSkillTags(unifiedSkills), [unifiedSkills]);

  const filteredSkills = useMemo(
    () =>
      filterUnifiedSkills(unifiedSkills, {
        status: statusFilter,
        tag: tagFilter,
        query: searchQuery,
      }),
    [unifiedSkills, statusFilter, tagFilter, searchQuery],
  );

  const selectedSkill = useMemo(
    () => unifiedSkills.find((s) => s.id === selectedSkillId) ?? null,
    [unifiedSkills, selectedSkillId],
  );

  const loadSkillPreview = useCallback(
    async (skill: UnifiedSkillItem) => {
      previewAbortRef.current?.abort();
      const controller = new AbortController();
      previewAbortRef.current = controller;
      const requestSeq = ++previewRequestSeqRef.current;
      previewFilesSkillIdRef.current = skill.id;
      const isCurrent = () =>
        !controller.signal.aborted &&
        previewAbortRef.current === controller &&
        requestSeq === previewRequestSeqRef.current;
      setLoadingPreview(true);
      setPreviewFiles([]);
      setLocalEntryContent('');
      setBackups([]);
      try {
        if (skill.local) {
          setLocalEntryContent(skill.local.content ?? '');
        }
        const loadRemoteTask = async () => {
          if (skill.remote && githubToken) {
            // On-demand single-file loading: populate full remote file list immediately,
            // then fetch ONLY the entry file (SKILL.md) to eliminate freezes & failure cascades.
            const initialFiles: SkillFileEntry[] =
              skill.remote.files.length > 0
                ? skill.remote.files.map((f) => ({ ...f }))
                : skill.remote.entryPath
                  ? [
                      {
                        path: skill.remote.entryPath,
                        relativePath: skill.remote.entryPath.split('/').pop() || 'SKILL.md',
                      },
                    ]
                  : [];
            setPreviewFiles(initialFiles);
            const entryFile =
              initialFiles.find((f) => f.path === skill.remote!.entryPath) ??
              initialFiles.find((f) => f.relativePath.toLowerCase() === 'skill.md') ??
              initialFiles[0];
            if (entryFile) {
              const loadedEntry = await loadRemoteSkillSingleFile({
                skill: skill.remote,
                file: entryFile,
                githubToken,
                signal: controller.signal,
              });
              if (!isCurrent()) return;
              setPreviewFiles((prev) => {
                const idx = prev.findIndex((f) => f.path === loadedEntry.path);
                if (idx >= 0) {
                  return prev.map((f) => (f.path === loadedEntry.path ? loadedEntry : f));
                }
                return [loadedEntry, ...prev];
              });
            }
          } else if (skill.local) {
            if (!isCurrent()) return;
            setPreviewFiles([
              {
                path: skill.local.entryFilePath,
                relativePath: skill.local.entryFileName,
                content: skill.local.content,
              },
            ]);
          }
        };

        const loadBackupsTask = async () => {
          if (!isDesktop || !window.electronAPI?.skills?.listBackups) return;
          try {
            const backupRes = await window.electronAPI.skills.listBackups();
            if (!isCurrent()) return;
            if (backupRes.ok && Array.isArray(backupRes.backups)) {
              setAllBackups(backupRes.backups);
              const slug = skill.slug;
              const slugPrefix = `${slug}/`;
              const matching = backupRes.backups.filter((b) => {
                if (
                  skill.local &&
                  (b.targetPath === skill.local.entryFilePath ||
                    b.targetPath === skill.local.dirPath)
                ) {
                  return true;
                }
                if (b.relativePath === slug || b.relativePath.startsWith(slugPrefix)) {
                  return true;
                }
                if (
                  skill.sourceRepo &&
                  b.sourceRepo === skill.sourceRepo &&
                  (b.relativePath.includes(slug) || b.targetPath.includes(slug))
                ) {
                  return true;
                }
                return false;
              });
              setBackups(matching);
            }
          } catch (error) {
            if (isAbortError(error, controller.signal) || !isCurrent()) return;
            console.error('Failed to load skill backups:', error);
          }
        };

        await Promise.all([loadRemoteTask(), loadBackupsTask()]);
      } catch (error) {
        if (isAbortError(error, controller.signal) || !isCurrent()) return;
        console.error('Failed to load skill preview:', error);
        toast(t('aiSkills.sync-failed'), 'error');
      } finally {
        if (isCurrent()) {
          setLoadingPreview(false);
        }
      }
    },
    [githubToken, isDesktop, t, toast],
  );

  const loadRemotePreviewFile = useCallback(
    async (skill: UnifiedSkillItem, relativePath: string): Promise<SkillFileEntry | null> => {
      if (!skill.remote || !githubToken) return null;
      const target = skill.remote.files.find(
        (f) => f.relativePath === relativePath || f.path === relativePath,
      );
      if (!target) return null;
      try {
        const loaded = await loadRemoteSkillSingleFile({
          skill: skill.remote,
          file: target,
          githubToken,
        });
        if (previewFilesSkillIdRef.current === skill.id) {
          setPreviewFiles((prev) => prev.map((f) => (f.path === loaded.path ? loaded : f)));
        }
        return loaded;
      } catch (error) {
        if (isAbortError(error)) return null;
        console.error('Failed to load remote skill file on demand:', error);
        return null;
      }
    },
    [githubToken],
  );

  const selectSkill = useCallback(
    (skill: UnifiedSkillItem | null) => {
      if (!skill) {
        previewAbortRef.current?.abort();
        previewAbortRef.current = null;
        previewRequestSeqRef.current += 1;
        previewFilesSkillIdRef.current = null;
        setLoadingPreview(false);
        setPreviewFiles([]);
        setLocalEntryContent('');
        setBackups([]);
      }
      setSelectedSkillId(skill ? skill.id : null);
      if (skill) {
        void loadSkillPreview(skill);
      }
    },
    [loadSkillPreview],
  );

  const analyzeSingleSkill = useCallback(
    async (
      skill: UnifiedSkillItem,
      overrideContent?: string,
      options?: { silentToast?: boolean; signal?: AbortSignal },
    ) => {
      if (!activeAiConfig) {
        if (!options?.silentToast) {
          toast(t('aiSkills.ai-config-required'), 'error');
        }
        return null;
      }
      const externalSignal = options?.signal;
      manualAnalyzeAbortRef.current.get(skill.id)?.abort();
      let manualController: AbortController | null = null;
      if (!externalSignal) {
        manualController = new AbortController();
        manualAnalyzeAbortRef.current.set(skill.id, manualController);
      }
      const signal = externalSignal ?? manualController?.signal;
      const sequence = (analyzeSeqRef.current.get(skill.id) ?? 0) + 1;
      analyzeSeqRef.current.set(skill.id, sequence);
      const isCurrent = () =>
        mountedRef.current && analyzeSeqRef.current.get(skill.id) === sequence;
      setAnalyzingSkillIds((prev) => new Set(prev).add(skill.id));
      try {
        let content = overrideContent ?? '';
        if (!content && skill.local?.content) {
          content = skill.local.content;
        }
        if (!content && skill.remote && githubToken) {
          const loaded = await loadRemoteSkillFiles({
            skill: skill.remote,
            githubToken,
            signal,
          });
          content = loaded.map((f) => f.content || '').join('\n\n');
        }
        const analysis = await analyzeSkillWithAi({
          skill,
          content: content || skill.description,
          aiConfig: activeAiConfig,
          language,
          signal,
        });
        if (!isCurrent()) return null;
        setAiAnalyses((prev) => ({ ...prev, [analysis.skillId]: analysis }));
        if (!options?.silentToast) {
          toast(t('aiSkills.ai-analyze-success'), 'success');
        }
        return analysis;
      } catch (error) {
        if (isAbortError(error, signal) || !isCurrent()) {
          return null;
        }
        console.error('Failed to analyze skill:', error);
        if (!options?.silentToast) {
          toast(t('aiSkills.ai-analyze-failed'), 'error');
        }
        return null;
      } finally {
        if (manualController && manualAnalyzeAbortRef.current.get(skill.id) === manualController) {
          manualAnalyzeAbortRef.current.delete(skill.id);
        }
        if (isCurrent()) {
          analyzeSeqRef.current.delete(skill.id);
          setAnalyzingSkillIds((prev) => {
            const next = new Set(prev);
            next.delete(skill.id);
            return next;
          });
        }
      }
    },
    [activeAiConfig, githubToken, language, t, toast],
  );

  const runBatchQueue = useCallback(
    async (
      targets: UnifiedSkillItem[],
      initialCompleted = 0,
      initialTotal?: number,
      initialFailed: string[] = [],
    ) => {
      if (!activeAiConfig || targets.length === 0) return;
      batchAbortRef.current?.abort();
      const controller = new AbortController();
      batchAbortRef.current = controller;

      const total = initialTotal ?? targets.length;
      let completed = initialCompleted;
      const pendingSet = new Set(targets.map((s) => s.id));
      const failedSet = new Set<string>(initialFailed);

      const persistProgress = () => {
        saveBatchCheckpoint({
          pendingIds: Array.from(pendingSet),
          failedIds: Array.from(failedSet),
          total,
          completed,
          language,
        });
        setBatchProgress({
          completed,
          total,
          failedIds: Array.from(failedSet),
          interrupted: false,
        });
      };

      setBatchAnalyzing(true);
      persistProgress();

      const queue = [...targets];
      const worker = async () => {
        while (queue.length > 0 && !controller.signal.aborted) {
          const nextSkill = queue.shift();
          if (!nextSkill) break;
          const result = await analyzeSingleSkill(nextSkill, undefined, {
            silentToast: true,
            signal: controller.signal,
          });
          if (controller.signal.aborted || batchAbortRef.current !== controller) {
            break;
          }
          pendingSet.delete(nextSkill.id);
          if (result) {
            completed += 1;
            failedSet.delete(nextSkill.id);
          } else {
            failedSet.add(nextSkill.id);
          }
          persistProgress();
        }
      };

      try {
        const workerCount = Math.min(BATCH_CONCURRENCY, targets.length);
        await Promise.all(Array.from({ length: workerCount }, () => worker()));
      } finally {
        const isCurrentController = batchAbortRef.current === controller;
        const wasAborted = controller.signal.aborted;
        if (isCurrentController) {
          batchAbortRef.current = null;
          setBatchAnalyzing(false);
          if (wasAborted) {
            setBatchProgress((prev) => (prev ? { ...prev, interrupted: true } : prev));
          } else {
            saveBatchCheckpoint(null);
            const failedList = Array.from(failedSet);
            if (failedList.length > 0) {
              setBatchProgress({
                completed,
                total,
                failedIds: failedList,
                interrupted: false,
              });
              toast(
                t('aiSkills.batch-partial-failed', {
                  completed,
                  total,
                  failed: failedList.length,
                }),
                'warning',
              );
            } else {
              setBatchProgress(null);
              toast(t('aiSkills.batch-analyze-complete', { count: completed }), 'success');
            }
          }
        }
      }
    },
    [activeAiConfig, analyzeSingleSkill, language, t, toast],
  );

  const analyzeBatchSkills = useCallback(
    async (options?: {
      forceRerun?: boolean;
      skillIds?: string[];
      skills?: UnifiedSkillItem[];
    }) => {
      if (!activeAiConfig) {
        toast(t('aiSkills.ai-config-required'), 'error');
        return;
      }
      const candidatePool = Array.isArray(options?.skills) ? options.skills : filteredSkills;
      let targets: UnifiedSkillItem[];
      if (Array.isArray(options?.skillIds) && options.skillIds.length > 0) {
        const idSet = new Set(options.skillIds);
        targets = unifiedSkills.filter((s) => idSet.has(s.id));
      } else if (options?.forceRerun) {
        targets = candidatePool;
      } else {
        targets = candidatePool.filter((s) => needsIncrementalAnalysis(s, language));
      }
      if (analyzingSkillIds.size > 0) {
        targets = targets.filter((s) => !analyzingSkillIds.has(s.id));
      }
      if (targets.length === 0) {
        toast(t('aiSkills.all-skills-analyzed'), 'info');
        return;
      }
      await runBatchQueue(targets);
    },
    [
      activeAiConfig,
      analyzingSkillIds,
      filteredSkills,
      language,
      runBatchQueue,
      t,
      toast,
      unifiedSkills,
    ],
  );

  const cancelBatchAnalyze = useCallback(() => {
    batchAbortRef.current?.abort();
    batchAbortRef.current = null;
    saveBatchCheckpoint(null);
    setBatchAnalyzing(false);
    setBatchProgress((prev) => (prev ? { ...prev, interrupted: true } : null));
  }, []);

  const dismissBatchProgress = useCallback(() => {
    setBatchProgress(null);
  }, []);

  const retryFailedBatchSkills = useCallback(async () => {
    if (!batchProgress || batchProgress.failedIds.length === 0) return;
    await analyzeBatchSkills({ skillIds: batchProgress.failedIds });
  }, [analyzeBatchSkills, batchProgress]);

  // Auto-resume interrupted batch analysis from localStorage checkpoint
  useEffect(() => {
    if (batchResumeAttemptedRef.current || batchAnalyzing || !activeAiConfig || !localScanReady) {
      return;
    }
    if (unifiedSkills.length === 0) {
      saveBatchCheckpoint(null);
      batchResumeAttemptedRef.current = true;
      return;
    }
    const checkpoint = loadBatchCheckpoint();
    if (!checkpoint) {
      saveBatchCheckpoint(null);
      batchResumeAttemptedRef.current = true;
      return;
    }
    const pendingSet = new Set(checkpoint.pendingIds);
    const remaining = unifiedSkills.filter((s) => pendingSet.has(s.id));
    batchResumeAttemptedRef.current = true;
    if (remaining.length === 0) {
      saveBatchCheckpoint(null);
      return;
    }
    void runBatchQueue(remaining, checkpoint.completed, checkpoint.total, checkpoint.failedIds);
  }, [activeAiConfig, batchAnalyzing, localScanReady, runBatchQueue, unifiedSkills]);

  const installOrSyncSkill = useCallback(
    async (skill: UnifiedSkillItem, targetRootId: string) => {
      if (!isDesktop || !window.electronAPI?.skills || !skill.remote) return false;
      setSyncingSkillId(skill.id);
      try {
        const canReusePreviewFiles =
          previewFilesSkillIdRef.current === skill.id &&
          previewFiles.length > 0 &&
          previewFiles.every((f) => typeof f.content === 'string');
        let files = canReusePreviewFiles ? previewFiles : [];
        if (files.length === 0 && githubToken) {
          files = await loadRemoteSkillFiles({ skill: skill.remote, githubToken });
        }
        if (files.length === 0) {
          toast(t('aiSkills.no-files-to-sync'), 'error');
          return false;
        }
        if (files.some((f) => typeof f.content !== 'string')) {
          toast(t('aiSkills.sync-failed'), 'error');
          return false;
        }
        const payloadFiles = files.map((f) => ({
          relativePath: f.relativePath,
          content: f.content as string,
        }));

        let availableRoots = roots;
        if (availableRoots.length === 0 && window.electronAPI.skills.getTargets) {
          const targetsRes = await window.electronAPI.skills.getTargets();
          if (targetsRes.ok && Array.isArray(targetsRes.targets)) {
            availableRoots = targetsRes.targets;
            setRoots(targetsRes.targets);
          }
        }
        const targetRoot = availableRoots.find((r) => r.id === targetRootId) ?? availableRoots[0];
        const targetDir = targetRoot?.dirPath;
        if (!targetDir) {
          toast(t('aiSkills.sync-failed'), 'error');
          return false;
        }

        let allowOverwrite = false;
        for (const file of payloadFiles) {
          const cleanRel = file.relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
          const slugPrefix = `${skill.slug}/`;
          const relativePath = cleanRel.startsWith(slugPrefix)
            ? cleanRel
            : `${skill.slug}/${cleanRel}`;

          const runInstall = (forceOverwrite: boolean) =>
            window.electronAPI!.skills!.installOrUpdate({
              targetDir,
              relativePath,
              content: file.content,
              sourceRepo: skill.remote!.repoFullName,
              sourcePath: skill.remote!.rootPath,
              remoteSha: skill.remote!.commitSha,
              forceOverwrite,
            });

          let res = await runInstall(allowOverwrite);
          if (!res.ok && res.requiresConfirmation) {
            const confirmed = await confirm(
              t('aiSkills.overwrite-confirm-title'),
              t('aiSkills.overwrite-confirm-message', {
                files: relativePath,
              }),
              { type: 'danger', confirmText: t('aiSkills.overwrite-and-backup') },
            );
            if (!confirmed) return false;
            allowOverwrite = true;
            res = await runInstall(true);
          }

          if (!res.ok) {
            toast(res.error || t('aiSkills.sync-failed'), 'error');
            return false;
          }
        }

        toast(t('aiSkills.sync-success'), 'success');
        await scanLocal();
        await loadSkillPreview(skill);
        return true;
      } catch (error) {
        if (isAbortError(error)) return false;
        console.error('Failed to install or sync skill:', error);
        toast(t('aiSkills.sync-failed'), 'error');
        return false;
      } finally {
        setSyncingSkillId(null);
      }
    },
    [confirm, githubToken, isDesktop, loadSkillPreview, previewFiles, roots, scanLocal, t, toast],
  );

  // `skills:rollback` reports a blocked restore as `{ errorCode: 'TARGET_EXISTS', error }`
  // (see skillsManager.rollbackSkill: "Refusing to overwrite an existing skill ..."), so the
  // code is the primary signal; the message checks only cover older/bridge-shaped payloads.
  const isBackupTargetExistsError = (res: { error?: string; errorCode?: string } | undefined) => {
    if (!res) return false;
    if (res.errorCode === 'TARGET_EXISTS') return true;
    const msg = String(res.error || '');
    return (
      msg.includes('TARGET_EXISTS') ||
      /already exists/i.test(msg) ||
      /refusing to overwrite/i.test(msg)
    );
  };

  const rollbackSkill = useCallback(
    async (skill: UnifiedSkillItem, backupId?: string) => {
      if (!isDesktop || !window.electronAPI?.skills || !backupId) return;
      const ok = await confirm(
        t('aiSkills.rollback-confirm-title'),
        t('aiSkills.rollback-confirm-message', { name: skill.name }),
        { type: 'danger', confirmText: t('aiSkills.rollback') },
      );
      if (!ok) return;
      setRollingBackSlug(skill.slug);
      try {
        const res = await window.electronAPI.skills.rollback(backupId);
        if (res.ok) {
          toast(t('aiSkills.rollback-success'), 'success');
          await scanLocal();
          await loadAllBackups();
          await loadSkillPreview(skill);
        } else if (isBackupTargetExistsError(res)) {
          toast(t('aiSkills.backup-restore-conflict'), 'error');
        } else {
          toast(res.error || t('aiSkills.rollback-failed'), 'error');
        }
      } catch (error) {
        console.error('Failed to rollback skill:', error);
        toast(t('aiSkills.rollback-failed'), 'error');
      } finally {
        setRollingBackSlug(null);
      }
    },
    [confirm, isDesktop, loadAllBackups, loadSkillPreview, scanLocal, t, toast],
  );

  const restoreBackupById = useCallback(
    async (backupId: string): Promise<boolean> => {
      if (!isDesktop || !window.electronAPI?.skills?.rollback || !backupId) return false;
      setRollingBackBackupId(backupId);
      try {
        const res = await window.electronAPI.skills.rollback(backupId);
        if (res.ok) {
          toast(t('aiSkills.backup-restore-success'), 'success');
          await scanLocal();
          await loadAllBackups();
          return true;
        }
        if (isBackupTargetExistsError(res)) {
          toast(t('aiSkills.backup-restore-conflict'), 'error');
        } else {
          toast(res.error || t('aiSkills.rollback-failed'), 'error');
        }
        return false;
      } catch (error) {
        console.error('Failed to restore skill backup:', error);
        toast(t('aiSkills.rollback-failed'), 'error');
        return false;
      } finally {
        setRollingBackBackupId(null);
      }
    },
    [isDesktop, loadAllBackups, scanLocal, t, toast],
  );

  const undoDeleteSnapshots = useCallback(
    async (snapshotIds: string[]) => {
      if (!isDesktop || !window.electronAPI?.skills?.rollback || snapshotIds.length === 0) return;
      const consumed = undoConsumedSnapshotIdsRef.current;
      const pendingIds = snapshotIds.filter((id) => !consumed.has(id));
      if (pendingIds.length === 0) return;
      for (const id of pendingIds) consumed.add(id);
      let restored = 0;
      let conflicts = 0;
      let failed = 0;
      for (const snapshotId of pendingIds) {
        try {
          const res = await window.electronAPI.skills.rollback(snapshotId);
          if (res.ok) {
            restored += 1;
          } else if (isBackupTargetExistsError(res)) {
            conflicts += 1;
          } else {
            failed += 1;
          }
        } catch {
          failed += 1;
        }
      }
      if (restored > 0) {
        await scanLocal();
        await loadAllBackups();
      }
      if (conflicts > 0 || failed > 0) {
        toast(
          t('aiSkills.undo-delete-partial', {
            restored,
            conflicts,
            failed,
          }),
          'warning',
        );
      } else {
        toast(t('aiSkills.undo-delete-success', { count: restored }), 'success');
      }
    },
    [isDesktop, loadAllBackups, scanLocal, t, toast],
  );

  const openSkillDir = useCallback(
    async (dirPath: string) => {
      if (!isDesktop || !window.electronAPI?.skills) return;
      try {
        const res = await window.electronAPI.skills.openDir(dirPath);
        if (res && !res.ok) {
          toast(
            res.error
              ? t('aiSkills.open-dir-failed-reason', { reason: res.error })
              : t('aiSkills.open-dir-failed'),
            'error',
          );
        }
      } catch (error) {
        console.error('Failed to open skill directory:', error);
        toast(t('aiSkills.open-dir-failed'), 'error');
      }
    },
    [isDesktop, t, toast],
  );

  const quickStarSourceRepo = useCallback(
    async (repoFullName: string) => {
      if (!githubToken) {
        toast(t('aiSkills.github-token-required'), 'error');
        return;
      }
      setStarringRepo(repoFullName);
      try {
        await starSkillSourceRepo(repoFullName, githubToken);
        toast(t('aiSkills.star-success', { repo: repoFullName }), 'success');
      } catch {
        toast(t('aiSkills.star-failed'), 'error');
      } finally {
        setStarringRepo(null);
      }
    },
    [githubToken, t, toast],
  );

  const collectLocalMutationTargets = useCallback(
    (skill: UnifiedSkillItem): ElectronSkillMutationTarget[] => {
      const instances =
        skill.localInstances && skill.localInstances.length > 0
          ? skill.localInstances
          : skill.local
            ? [
                {
                  id: skill.local.id,
                  rootId: skill.local.rootId,
                  rootLabel: skill.local.rootLabel,
                  rootDir: skill.local.rootDir,
                  dirPath: skill.local.dirPath,
                  entryFilePath: skill.local.entryFilePath,
                  entryFileName: skill.local.entryFileName,
                  enabled: skill.local.enabled !== false,
                  isManaged: skill.local.isManaged,
                  isReadOnly: skill.local.isReadOnly,
                  disabledId: skill.local.disabledId,
                  contentHash: skill.local.contentHash,
                  updatedAt: skill.local.updatedAt,
                },
              ]
            : [];
      return instances
        .filter((inst) => !inst.isReadOnly)
        .map((inst) => ({
          dirPath: inst.dirPath,
          filePath: inst.entryFilePath,
          fileName: inst.entryFileName,
          scope: inst.rootId,
          relativePath: inst.entryFileName,
          name: skill.name,
          sourceRepo: skill.sourceRepo,
          disabledId: inst.disabledId,
        }));
    },
    [],
  );

  const batchSetLocalSkillsEnabled = useCallback(
    async (skills: UnifiedSkillItem[], enabled: boolean) => {
      if (!isDesktop || !window.electronAPI?.skills?.setSkillEnabled) return;
      const targets: ElectronSkillMutationTarget[] = [];
      let skipped = 0;
      for (const skill of skills) {
        const localTargets = collectLocalMutationTargets(skill).filter((tgt) => {
          const isCurrentlyEnabled = !tgt.disabledId;
          return isCurrentlyEnabled !== enabled;
        });
        if (localTargets.length === 0) {
          skipped += 1;
        } else {
          targets.push(...localTargets);
        }
      }
      if (targets.length === 0) {
        toast(t('aiSkills.batch-nothing-to-change'), 'info');
        return;
      }
      setBatchOperating(true);
      try {
        const res = await window.electronAPI.skills.setSkillEnabled(targets, enabled);
        if (!res.ok && (!res.results || res.results.length === 0)) {
          toast(res.error || t('aiSkills.toggle-enabled-failed'), 'error');
          return;
        }
        const succeeded = res.succeeded ?? res.results?.filter((r) => r.ok).length ?? 0;
        const failed = res.failed ?? res.results?.filter((r) => !r.ok).length ?? 0;
        toast(
          enabled
            ? t('aiSkills.batch-enable-result', { succeeded, skipped, failed })
            : t('aiSkills.batch-disable-result', { succeeded, skipped, failed }),
          failed > 0 ? 'warning' : 'success',
        );
        await scanLocal();
      } catch (error) {
        console.error('Batch toggle enabled failed:', error);
        toast(t('aiSkills.toggle-enabled-failed'), 'error');
      } finally {
        setBatchOperating(false);
      }
    },
    [collectLocalMutationTargets, isDesktop, scanLocal, t, toast],
  );

  const batchUpdateLocalSkills = useCallback(
    async (skills: UnifiedSkillItem[]) => {
      if (!isDesktop || !window.electronAPI?.skills) return;
      if (!githubToken) {
        toast(t('aiSkills.github-token-required'), 'error');
        return;
      }
      const updatableEntries = skills
        .map((skill) => {
          const writableInstances =
            skill.localInstances && skill.localInstances.length > 0
              ? skill.localInstances.filter(
                  (inst) => !inst.isReadOnly && !inst.isSymlink && inst.enabled !== false,
                )
              : skill.local &&
                  !skill.local.isReadOnly &&
                  !skill.local.isSymlink &&
                  skill.local.enabled !== false
                ? [skill.local]
                : [];
          return { skill, writableInstances };
        })
        .filter(
          ({ skill, writableInstances }) =>
            writableInstances.length > 0 &&
            Boolean(skill.remote) &&
            skill.status === 'update_available',
        );

      if (updatableEntries.length === 0) {
        toast(t('aiSkills.batch-nothing-to-change'), 'info');
        return;
      }

      const namesList = updatableEntries.map(({ skill }) => `• ${skill.name}`).join('\n');
      const confirmed = await confirm(
        t('aiSkills.batch-update-confirm-title', { count: updatableEntries.length }),
        t('aiSkills.batch-update-confirm-message', {
          count: updatableEntries.length,
          names: namesList,
        }),
        { type: 'danger', confirmText: t('aiSkills.overwrite-and-backup') },
      );
      if (!confirmed) return;

      setBatchOperating(true);
      let updated = 0;
      const skipped = skills.length - updatableEntries.length;
      let failed = 0;
      try {
        let availableRoots = roots;
        if (availableRoots.length === 0 && window.electronAPI.skills.getTargets) {
          const targetsRes = await window.electronAPI.skills.getTargets();
          if (targetsRes.ok && Array.isArray(targetsRes.targets)) {
            availableRoots = targetsRes.targets;
            setRoots(targetsRes.targets);
          }
        }
        for (const { skill, writableInstances } of updatableEntries) {
          try {
            const files = await loadRemoteSkillFiles({ skill: skill.remote!, githubToken });
            const targetDirs = Array.from(
              new Set(
                writableInstances
                  .map(
                    (inst) =>
                      availableRoots.find((r) => r.id === inst.rootId)?.dirPath ??
                      inst.rootDir ??
                      availableRoots[0]?.dirPath,
                  )
                  .filter((dir): dir is string => Boolean(dir)),
              ),
            );
            if (targetDirs.length === 0 || files.length === 0) {
              failed += 1;
              continue;
            }
            let skillOk = true;
            for (const targetDir of targetDirs) {
              for (const file of files) {
                if (typeof file.content !== 'string') {
                  skillOk = false;
                  break;
                }
                const cleanRel = file.relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
                const slugPrefix = `${skill.slug}/`;
                const relativePath = cleanRel.startsWith(slugPrefix)
                  ? cleanRel
                  : `${skill.slug}/${cleanRel}`;
                const res = await window.electronAPI.skills.installOrUpdate({
                  targetDir,
                  relativePath,
                  content: file.content,
                  sourceRepo: skill.remote!.repoFullName,
                  sourcePath: skill.remote!.rootPath,
                  remoteSha: skill.remote!.commitSha,
                  forceOverwrite: true,
                });
                if (!res.ok) {
                  skillOk = false;
                  break;
                }
              }
              if (!skillOk) break;
            }
            if (skillOk) updated += 1;
            else failed += 1;
          } catch {
            failed += 1;
          }
        }
        toast(
          t('aiSkills.batch-update-result', { updated, skipped, failed }),
          failed > 0 ? 'warning' : 'success',
        );
        await scanLocal();
        await loadAllBackups();
      } finally {
        setBatchOperating(false);
      }
    },
    [confirm, githubToken, isDesktop, loadAllBackups, roots, scanLocal, t, toast],
  );

  const batchDeleteLocalSkills = useCallback(
    async (skills: UnifiedSkillItem[]): Promise<boolean> => {
      if (!isDesktop || !window.electronAPI?.skills?.deleteSkill) return false;
      const deletable = skills.filter((s) => Boolean(s.local && !s.local.isReadOnly));
      if (deletable.length === 0) {
        toast(t('aiSkills.batch-nothing-to-change'), 'info');
        return false;
      }
      const namesList = deletable.map((s) => `• ${s.name}`).join('\n');
      const confirmed = await confirm(
        t('aiSkills.batch-delete-confirm-title', { count: deletable.length }),
        t('aiSkills.batch-delete-confirm-message', {
          count: deletable.length,
          names: namesList,
        }),
        { type: 'danger', confirmText: t('aiSkills.delete-with-backup') },
      );
      if (!confirmed) return false;

      const targets = deletable.flatMap((s) => collectLocalMutationTargets(s));
      setBatchOperating(true);
      try {
        const res = await window.electronAPI.skills.deleteSkill(targets);
        if (!res.ok && (!res.results || res.results.length === 0)) {
          toast(res.error || t('aiSkills.delete-failed'), 'error');
          return false;
        }
        const succeeded = res.results?.filter((r) => r.ok).length ?? 0;
        const failedResults = res.results?.filter((r) => !r.ok) ?? [];
        const snapshotIds = (res.snapshotIds ?? []).filter(
          (id): id is string => typeof id === 'string' && id.trim().length > 0,
        );
        const undoToastOptions =
          snapshotIds.length > 0
            ? {
                duration: 8000,
                action: {
                  label: t('aiSkills.undo-delete'),
                  onClick: () => void undoDeleteSnapshots(snapshotIds),
                },
              }
            : undefined;
        if (failedResults.length > 0) {
          const detail = failedResults
            .map((r) => r.error || r.errorCode || 'error')
            .slice(0, 3)
            .join('; ');
          toast(
            t('aiSkills.batch-delete-partial', {
              succeeded,
              failed: failedResults.length,
              detail,
            }),
            'warning',
            undoToastOptions,
          );
        } else {
          toast(
            t('aiSkills.batch-delete-success', { count: succeeded }),
            'success',
            undoToastOptions,
          );
        }
        await scanLocal();
        await loadAllBackups();
        return true;
      } catch (error) {
        console.error('Batch delete skills failed:', error);
        toast(t('aiSkills.delete-failed'), 'error');
        return false;
      } finally {
        setBatchOperating(false);
      }
    },
    [
      collectLocalMutationTargets,
      confirm,
      isDesktop,
      loadAllBackups,
      scanLocal,
      t,
      toast,
      undoDeleteSnapshots,
    ],
  );

  const setAgentInjection = useCallback(
    async (skill: UnifiedSkillItem, agentId: string, enabled: boolean) => {
      if (!isDesktop || !window.electronAPI?.skills?.setAgentInjection || !skill.local) return;
      const key = `${skill.id}:${agentId}`;
      setTogglingAgentKey(key);
      try {
        const existingInstance = skill.localInstances?.find((i) => i.rootId === agentId);
        const res = await window.electronAPI.skills.setAgentInjection({
          skillSlug: skill.slug,
          sourceDirPath:
            existingInstance?.dirPath ||
            skill.local.canonicalPath?.replace(/[\\/][^\\/]+$/, '') ||
            skill.local.dirPath,
          sourceFilePath: existingInstance?.entryFilePath || skill.local.entryFilePath,
          agentId,
          enabled,
          name: skill.name,
          disabledId: existingInstance?.disabledId,
        });
        if (res.ok) {
          if (enabled) {
            toast(
              res.mode === 'copy'
                ? t('aiSkills.agent-inject-copy-success', { agent: agentId })
                : t('aiSkills.agent-inject-success', { agent: agentId }),
              'success',
            );
          } else {
            toast(
              res.quarantined
                ? t('aiSkills.agent-uninject-quarantined', { agent: agentId })
                : t('aiSkills.agent-uninject-success', { agent: agentId }),
              'success',
            );
          }
          await scanLocal();
        } else {
          toast(res.error || t('aiSkills.agent-inject-failed'), 'error');
        }
      } catch (error) {
        console.error('Failed to toggle agent injection:', error);
        toast(t('aiSkills.agent-inject-failed'), 'error');
      } finally {
        setTogglingAgentKey(null);
      }
    },
    [isDesktop, scanLocal, t, toast],
  );

  return {
    isDesktop,
    roots,
    workspaceDir,
    unifiedSkills,
    filteredSkills,
    statusCounts,
    availableTags,
    statusFilter,
    setStatusFilter,
    tagFilter,
    setTagFilter,
    searchQuery,
    setSearchQuery,
    scanningLocal,
    scanningWorkspace,
    probingRemote,
    probeStatus,
    probeProgress,
    pauseProbe,
    resumeProbe,
    stopProbe,
    cleanupInvalidCache,
    scenariosCleanupSeq,
    batchOperating,
    batchUpdateLocalSkills,
    batchSetLocalSkillsEnabled,
    batchDeleteLocalSkills,
    togglingAgentKey,
    setAgentInjection,
    analyzingSkillIds,
    batchAnalyzing,
    batchProgress,
    cancelBatchAnalyze,
    dismissBatchProgress,
    retryFailedBatchSkills,
    activeAiConfig,
    language,
    syncingSkillId,
    rollingBackSlug,
    starringRepo,
    selectedSkill,
    selectSkill,
    previewFiles,
    loadRemotePreviewFile,
    localEntryContent,
    loadingPreview,
    backups,
    allBackups,
    loadingBackups,
    rollingBackBackupId,
    loadAllBackups,
    restoreBackupById,
    undoDeleteSnapshots,
    scanLocal,
    scanWorkspace,
    probeRemote,
    analyzeSingleSkill,
    analyzeBatchSkills,
    installOrSyncSkill,
    rollbackSkill,
    openSkillDir,
    quickStarSourceRepo,
  };
}

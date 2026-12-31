import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../../../store/useAppStore';
import { isElectron } from '../../../services/electronProxy';
import {
  analyzeSkillWithAi,
  loadCachedRemoteSkills,
  loadRemoteSkillFiles,
  loadSkillAiAnalyses,
  probeStarredRepositoriesForSkills,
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
  SkillSyncStatus,
  UnifiedSkillItem,
} from '../../../types/aiSkills';
import type {
  ElectronLocalSkillEntry,
  ElectronSkillBackupEntry,
  ElectronSkillTargetDir,
} from '../../../types/electron-desktop-extensions';

const SCOPE_LABELS: Record<ElectronLocalSkillEntry['scope'], string> = {
  claude: 'Claude Code (~/.claude/skills)',
  codex: 'Codex (~/.codex/skills)',
  cursor: 'Cursor (~/.cursor)',
  agents: 'Agents (~/.agents/skills)',
  workspace: 'Workspace',
};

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
    dirPath,
    entryFilePath: entry.filePath,
    entryFileName: entry.fileName,
    contentHash: entry.contentHash,
    content: entry.content,
    isManaged: entry.managed,
    isReadOnly: entry.scope === 'workspace',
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
  const [probingRemote, setProbingRemote] = useState(false);
  const [probeProgress, setProbeProgress] = useState<{
    completed: number;
    total: number;
    repoFullName: string;
  } | null>(null);
  const [analyzingSkillIds, setAnalyzingSkillIds] = useState<Set<string>>(new Set());
  const [batchAnalyzing, setBatchAnalyzing] = useState(false);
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

  const probeAbortRef = useRef<AbortController | null>(null);
  const probeRequestSeqRef = useRef(0);
  const previewAbortRef = useRef<AbortController | null>(null);
  const previewRequestSeqRef = useRef(0);
  const previewFilesSkillIdRef = useRef<string | null>(null);

  useEffect(
    () => () => {
      probeAbortRef.current?.abort();
      probeAbortRef.current = null;
      previewAbortRef.current?.abort();
      previewAbortRef.current = null;
    },
    [],
  );

  const scanLocal = useCallback(async () => {
    if (!isDesktop || !window.electronAPI?.skills) return;
    setScanningLocal(true);
    try {
      const [scanRes, targetsRes] = await Promise.all([
        window.electronAPI.skills.scanLocal(
          workspaceDir ? { workspaceRoots: [workspaceDir] } : undefined,
        ),
        window.electronAPI.skills.getTargets(),
      ]);
      if (scanRes.ok) {
        const mapped = (scanRes.skills ?? []).map(mapElectronSkillToLocal);
        setLocalSkills(mapped.filter((s) => s.rootId !== 'workspace'));
        setWorkspaceSkills(mapped.filter((s) => s.rootId === 'workspace'));
      }
      if (targetsRes.ok && Array.isArray(targetsRes.targets)) {
        setRoots(targetsRes.targets);
      }
    } catch (error) {
      console.error('Failed to scan local skills:', error);
    } finally {
      setScanningLocal(false);
    }
  }, [isDesktop, workspaceDir]);

  useEffect(() => {
    if (isDesktop) {
      void scanLocal();
    }
  }, [isDesktop, scanLocal]);

  const scanWorkspace = useCallback(async () => {
    if (!isDesktop || !window.electronAPI?.skills) return;
    const picked = await window.electronAPI.localApps?.selectPath('directory');
    if (!picked?.ok || !picked.filePath) return;
    setWorkspaceDir(picked.filePath);
    const res = await window.electronAPI.skills.scanLocal({
      workspaceRoots: [picked.filePath],
    });
    if (res.ok) {
      const ws = (res.skills ?? [])
        .map(mapElectronSkillToLocal)
        .filter((s) => s.rootId === 'workspace');
      setWorkspaceSkills(ws);
      toast(t('aiSkills.workspace-scan-complete', { count: ws.length }), 'success');
    }
  }, [isDesktop, t, toast]);

  const probeRemote = useCallback(async () => {
    if (!githubToken) {
      toast(t('aiSkills.github-token-required'), 'error');
      return;
    }
    probeAbortRef.current?.abort();
    const controller = new AbortController();
    probeAbortRef.current = controller;
    const requestSeq = ++probeRequestSeqRef.current;
    const isCurrent = () =>
      !controller.signal.aborted &&
      probeAbortRef.current === controller &&
      requestSeq === probeRequestSeqRef.current;
    setProbingRemote(true);
    setProbeProgress(null);
    try {
      const found = await probeStarredRepositoriesForSkills({
        repositories,
        githubToken,
        signal: controller.signal,
        onProgress: (p) => {
          if (isCurrent()) {
            setProbeProgress(p);
          }
        },
      });
      if (!isCurrent()) return;
      setRemoteSkills(found);
      toast(t('aiSkills.remote-probe-complete', { count: found.length }), 'success');
    } catch (error) {
      if (isAbortError(error, controller.signal) || !isCurrent()) return;
      console.error('Failed to probe remote skills:', error);
      toast(t('aiSkills.remote-probe-failed'), 'error');
    } finally {
      if (isCurrent()) {
        setProbingRemote(false);
        setProbeProgress(null);
      }
    }
  }, [githubToken, repositories, t, toast]);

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
          if (isDesktop && window.electronAPI?.skills) {
            try {
              const backupRes = await window.electronAPI.skills.listBackups();
              if (!isCurrent()) return;
              if (backupRes.ok && Array.isArray(backupRes.backups)) {
                const matching = backupRes.backups.filter(
                  (b) =>
                    b.targetPath === skill.local?.entryFilePath ||
                    b.relativePath.includes(skill.slug),
                );
                setBackups(matching);
              }
            } catch (error) {
              if (isAbortError(error, controller.signal) || !isCurrent()) return;
              console.error('Failed to load skill backups:', error);
            }
          }
        }
        if (skill.remote && githubToken) {
          const loaded = await loadRemoteSkillFiles({
            skill: skill.remote,
            githubToken,
            signal: controller.signal,
          });
          if (!isCurrent()) return;
          setPreviewFiles(loaded);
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

  const selectSkill = useCallback(
    (skill: UnifiedSkillItem | null) => {
      setSelectedSkillId(skill ? skill.id : null);
      if (skill) {
        void loadSkillPreview(skill);
      }
    },
    [loadSkillPreview],
  );

  const analyzeSingleSkill = useCallback(
    async (skill: UnifiedSkillItem, overrideContent?: string) => {
      if (!activeAiConfig) {
        toast(t('aiSkills.ai-config-required'), 'error');
        return null;
      }
      setAnalyzingSkillIds((prev) => new Set(prev).add(skill.id));
      try {
        let content = overrideContent ?? '';
        if (!content && skill.local?.content) {
          content = skill.local.content;
        }
        if (!content && skill.remote && githubToken) {
          const loaded = await loadRemoteSkillFiles({ skill: skill.remote, githubToken });
          content = loaded.map((f) => f.content || '').join('\n\n');
        }
        const analysis = await analyzeSkillWithAi({
          skill,
          content: content || skill.description,
          aiConfig: activeAiConfig,
          language,
        });
        setAiAnalyses((prev) => ({ ...prev, [analysis.skillId]: analysis }));
        toast(t('aiSkills.ai-analyze-success'), 'success');
        return analysis;
      } catch (error) {
        console.error('Failed to analyze skill:', error);
        toast(t('aiSkills.ai-analyze-failed'), 'error');
        return null;
      } finally {
        setAnalyzingSkillIds((prev) => {
          const next = new Set(prev);
          next.delete(skill.id);
          return next;
        });
      }
    },
    [activeAiConfig, githubToken, language, t, toast],
  );

  const analyzeBatchSkills = useCallback(async () => {
    if (!activeAiConfig) {
      toast(t('aiSkills.ai-config-required'), 'error');
      return;
    }
    const targets = filteredSkills.filter((s) => !s.aiAnalysis).slice(0, 10);
    if (targets.length === 0) {
      toast(t('aiSkills.all-skills-analyzed'), 'info');
      return;
    }
    setBatchAnalyzing(true);
    try {
      for (const skill of targets) {
        await analyzeSingleSkill(skill);
      }
    } finally {
      setBatchAnalyzing(false);
    }
  }, [activeAiConfig, analyzeSingleSkill, filteredSkills, t, toast]);

  const installOrSyncSkill = useCallback(
    async (skill: UnifiedSkillItem, targetRootId: string) => {
      if (!isDesktop || !window.electronAPI?.skills || !skill.remote) return false;
      setSyncingSkillId(skill.id);
      try {
        let files =
          previewFilesSkillIdRef.current === skill.id && previewFiles.length > 0
            ? previewFiles
            : [];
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
          await loadSkillPreview(skill);
        } else {
          toast(res.error || t('aiSkills.rollback-failed'), 'error');
        }
      } finally {
        setRollingBackSlug(null);
      }
    },
    [confirm, isDesktop, loadSkillPreview, scanLocal, t, toast],
  );

  const openSkillDir = useCallback(
    async (dirPath: string) => {
      if (!isDesktop || !window.electronAPI?.skills) return;
      await window.electronAPI.skills.openDir(dirPath);
    },
    [isDesktop],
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
    probingRemote,
    probeProgress,
    analyzingSkillIds,
    batchAnalyzing,
    syncingSkillId,
    rollingBackSlug,
    starringRepo,
    selectedSkill,
    selectSkill,
    previewFiles,
    localEntryContent,
    loadingPreview,
    backups,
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

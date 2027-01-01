import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  GitCompare,
  Link2,
  LoaderCircle,
  Power,
  PowerOff,
  RotateCcw,
  Sparkles,
  Star,
  Trash2,
} from 'lucide-react';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from './ui/sheet';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import MarkdownRenderer from './MarkdownRenderer';
import { SkillPreviewErrorBoundary } from './SkillPreviewErrorBoundary';
import { useT } from '../i18n/useT';
import { useDialog } from '../hooks/useDialog';
import { computeSkillLineDiff, isDiffTooLarge } from '../features/skills/application/skillsEngine';
import type { SkillFileEntry, UnifiedSkillItem } from '../types/aiSkills';
import type {
  ElectronSkillBackupEntry,
  ElectronSkillMutationTarget,
  ElectronSkillTargetDir,
  ElectronSkillTreeNode,
} from '../types/electron-desktop-extensions';

const DRAWER_WIDTH_STORAGE_KEY = 'gsm:ai-skills-drawer-width:v1';
const DEFAULT_DRAWER_WIDTH = 960;
const MIN_DRAWER_WIDTH = 720;
const MAX_DRAWER_WIDTH = 1280;

function loadStoredDrawerWidth(): number {
  try {
    const raw = localStorage.getItem(DRAWER_WIDTH_STORAGE_KEY);
    if (!raw) return DEFAULT_DRAWER_WIDTH;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return DEFAULT_DRAWER_WIDTH;
    return Math.min(MAX_DRAWER_WIDTH, Math.max(MIN_DRAWER_WIDTH, Math.round(parsed)));
  } catch {
    return DEFAULT_DRAWER_WIDTH;
  }
}

function saveStoredDrawerWidth(width: number): void {
  try {
    localStorage.setItem(DRAWER_WIDTH_STORAGE_KEY, String(Math.round(width)));
  } catch {
    // ignore storage errors
  }
}

const AGENT_TARGETS: Array<{ id: string; label: string; pathHint: string }> = [
  { id: 'claude', label: 'Claude Code', pathHint: '~/.claude/skills' },
  { id: 'codex', label: 'Codex', pathHint: '~/.codex/skills' },
  { id: 'cursor', label: 'Cursor', pathHint: '~/.cursor/rules' },
  { id: 'windsurf', label: 'Windsurf', pathHint: '~/.codeium/windsurf/skills' },
  { id: 'agents', label: 'Agents', pathHint: '~/.agents/skills' },
];

interface SkillPreviewDrawerProps {
  skill: UnifiedSkillItem | null;
  onClose: () => void;
  isDesktop: boolean;
  roots: ElectronSkillTargetDir[];
  previewFiles: SkillFileEntry[];
  localEntryContent: string;
  loadingPreview: boolean;
  backups: ElectronSkillBackupEntry[];
  isAnalyzing: boolean;
  isSyncing: boolean;
  isRollingBack: boolean;
  isStarring: boolean;
  togglingAgentKey?: string | null;
  onAnalyze: (skill: UnifiedSkillItem, content?: string) => void;
  onInstallOrSync: (skill: UnifiedSkillItem, targetRootId: string) => void;
  onRollback: (skill: UnifiedSkillItem, backupId?: string) => void;
  onOpenDir: (dirPath: string) => void;
  onQuickStar: (repoFullName: string) => void;
  onLoadRemoteFile?: (
    skill: UnifiedSkillItem,
    relativePath: string,
  ) => Promise<SkillFileEntry | null>;
  onToggleAgentInjection?: (skill: UnifiedSkillItem, agentId: string, enabled: boolean) => void;
  onUndoDelete?: (snapshotIds: string[]) => void | Promise<void>;
  onSkillMutated?: () => void;
}

function buildTreeFromPreviewFiles(files: SkillFileEntry[]): ElectronSkillTreeNode[] {
  interface MutableDir {
    name: string;
    relativePath: string;
    dirs: Map<string, MutableDir>;
    files: ElectronSkillTreeNode[];
  }
  const root: MutableDir = { name: '', relativePath: '', dirs: new Map(), files: [] };

  for (const file of files) {
    const cleanRel = (file.relativePath || file.path).replace(/\\/g, '/').replace(/^\/+/, '');
    const parts = cleanRel.split('/').filter(Boolean);
    if (parts.length === 0) continue;
    let cursor = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const seg = parts[i];
      const nextRel = cursor.relativePath ? `${cursor.relativePath}/${seg}` : seg;
      let child = cursor.dirs.get(seg);
      if (!child) {
        child = { name: seg, relativePath: nextRel, dirs: new Map(), files: [] };
        cursor.dirs.set(seg, child);
      }
      cursor = child;
    }
    const fileName = parts[parts.length - 1];
    const dotIdx = fileName.lastIndexOf('.');
    cursor.files.push({
      name: fileName,
      relativePath: cleanRel,
      type: 'file',
      ext: dotIdx > 0 ? fileName.slice(dotIdx).toLowerCase() : undefined,
      sizeBytes: file.size,
      tooLarge: file.tooLarge,
    });
  }

  const toNodes = (dir: MutableDir, depth: number): ElectronSkillTreeNode[] => {
    const dirNodes: ElectronSkillTreeNode[] = Array.from(dir.dirs.values())
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((d) => ({
        name: d.name,
        relativePath: d.relativePath,
        type: 'dir' as const,
        children: toNodes(d, depth + 1),
      }));
    const fileNodes = [...dir.files].sort((a, b) => {
      if (depth === 0) {
        const aEntry = a.name.toUpperCase() === 'SKILL.MD';
        const bEntry = b.name.toUpperCase() === 'SKILL.MD';
        if (aEntry !== bEntry) return aEntry ? -1 : 1;
      }
      return a.name.localeCompare(b.name);
    });
    return [...dirNodes, ...fileNodes];
  };

  return toNodes(root, 0);
}

function findFirstFilePath(nodes: ElectronSkillTreeNode[]): string | null {
  const directEntry = nodes.find(
    (node) => node.type === 'file' && node.name.toUpperCase() === 'SKILL.MD',
  );
  if (directEntry) return directEntry.relativePath;
  const directFile = nodes.find((node) => node.type === 'file');
  if (directFile) return directFile.relativePath;
  for (const node of nodes) {
    if (node.children) {
      const nested = findFirstFilePath(node.children);
      if (nested) return nested;
    }
  }
  return null;
}

function collectDirPaths(nodes: ElectronSkillTreeNode[], out = new Set<string>()): Set<string> {
  for (const node of nodes) {
    if (node.type === 'dir') {
      out.add(node.relativePath);
      if (node.children) collectDirPaths(node.children, out);
    }
  }
  return out;
}

function isMarkdownFile(filePath: string): boolean {
  return /\.(md|mdc|markdown)$/i.test(filePath);
}

function normalizeComparablePath(filePath?: string): string {
  const normalized = String(filePath || '')
    .replace(/\\/g, '/')
    .replace(/\/+$/, '');
  return /^[A-Za-z]:/.test(normalized) ? normalized.toLowerCase() : normalized;
}

function stripLeadingFrontmatter(content: string): string {
  return content.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '');
}

export const SkillPreviewDrawer: React.FC<SkillPreviewDrawerProps> = ({
  skill,
  onClose,
  isDesktop,
  roots,
  previewFiles,
  localEntryContent,
  loadingPreview,
  backups,
  isAnalyzing,
  isSyncing,
  isRollingBack,
  isStarring,
  togglingAgentKey = null,
  onAnalyze,
  onInstallOrSync,
  onRollback,
  onOpenDir,
  onQuickStar,
  onLoadRemoteFile,
  onToggleAgentInjection,
  onUndoDelete,
  onSkillMutated,
}) => {
  const t = useT('app');
  const tRef = useRef(t);
  tRef.current = t;
  const { toast, confirm } = useDialog();
  const [activeTab, setActiveTab] = useState<'preview' | 'sync'>('preview');
  const [targetRootId, setTargetRootId] = useState<string>('claude');
  const [drawerWidth, setDrawerWidth] = useState<number>(() => loadStoredDrawerWidth());
  const drawerWidthRef = useRef(drawerWidth);
  drawerWidthRef.current = drawerWidth;
  const [resizingDrawer, setResizingDrawer] = useState(false);
  const resizeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
    };
  }, []);

  const handleResizePointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    resizeCleanupRef.current?.();
    resizeCleanupRef.current = null;

    const startX = event.clientX;
    const startWidth = drawerWidthRef.current;
    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    setResizingDrawer(true);

    const onPointerMove = (moveEvent: PointerEvent) => {
      const delta = startX - moveEvent.clientX;
      const nextWidth = Math.min(
        MAX_DRAWER_WIDTH,
        Math.max(MIN_DRAWER_WIDTH, Math.round(startWidth + delta)),
      );
      drawerWidthRef.current = nextWidth;
      setDrawerWidth(nextWidth);
    };

    const cleanup = () => {
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor;
      setResizingDrawer(false);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerEnd);
      window.removeEventListener('pointercancel', onPointerEnd);
      if (resizeCleanupRef.current === cleanup) {
        resizeCleanupRef.current = null;
      }
    };

    const onPointerEnd = () => {
      saveStoredDrawerWidth(drawerWidthRef.current);
      cleanup();
    };

    resizeCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerEnd);
    window.addEventListener('pointercancel', onPointerEnd);
  }, []);

  // S1: Directory tree & on-demand file reading state
  const [fetchedLocalTree, setFetchedLocalTree] = useState<{
    skillId: string;
    nodes: ElectronSkillTreeNode[];
  } | null>(null);
  const [loadingTree, setLoadingTree] = useState(false);
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set());
  const [selectedRelPath, setSelectedRelPath] = useState<string>('');
  const [fileContentCache, setFileContentCache] = useState<Record<string, string>>({});
  const fileContentCacheRef = useRef<Record<string, string>>({});
  const [loadingFile, setLoadingFile] = useState(false);
  const [fileReadError, setFileReadError] = useState<string | null>(null);
  const [rawViewMode, setRawViewMode] = useState(false);

  // S1: Quarantine toggle & safe delete loading states
  const [togglingEnabled, setTogglingEnabled] = useState(false);
  const [deletingSkill, setDeletingSkill] = useState(false);

  const availableRoots = useMemo<ElectronSkillTargetDir[]>(
    () =>
      roots.length > 0
        ? roots
        : [
            {
              id: 'claude',
              label: 'Claude Code (~/.claude/skills)',
              dirPath: '~/.claude/skills',
            },
            {
              id: 'codex',
              label: 'Codex (~/.codex/skills)',
              dirPath: '~/.codex/skills',
            },
            {
              id: 'cursor',
              label: 'Cursor (~/.cursor/rules)',
              dirPath: '~/.cursor/rules',
            },
            {
              id: 'windsurf',
              label: 'Windsurf (~/.codeium/windsurf/skills)',
              dirPath: '~/.codeium/windsurf/skills',
            },
            {
              id: 'agents',
              label: 'Agents (~/.agents/skills)',
              dirPath: '~/.agents/skills',
            },
          ],
    [roots],
  );
  const availableRootsRef = useRef(availableRoots);
  availableRootsRef.current = availableRoots;
  const skillRef = useRef(skill);
  skillRef.current = skill;

  // Reset state when switching skills
  const isRootLevelLocalFile = Boolean(
    skill?.local?.rootDir &&
    normalizeComparablePath(skill.local.rootDir) === normalizeComparablePath(skill.local.dirPath),
  );

  useEffect(() => {
    setActiveTab('preview');
    setFetchedLocalTree(null);
    setSelectedRelPath('');
    fileContentCacheRef.current = {};
    setFileContentCache({});
    setLoadingFile(false);
    setFileReadError(null);
    setRawViewMode(false);
    const currentSkill = skillRef.current;
    const currentRoots = availableRootsRef.current;
    const rootLevelFile = Boolean(
      currentSkill?.local?.rootDir &&
      normalizeComparablePath(currentSkill.local.rootDir) ===
        normalizeComparablePath(currentSkill.local.dirPath),
    );
    if (rootLevelFile && currentSkill?.local?.entryFileName) {
      setSelectedRelPath(currentSkill.local.entryFileName);
    }
    const preferred =
      currentSkill?.local?.rootId && !currentSkill.local.isReadOnly
        ? currentSkill.local.rootId
        : null;
    if (preferred && currentRoots.some((r) => r.id === preferred)) {
      setTargetRootId(preferred);
      return;
    }
    setTargetRootId(currentRoots[0]?.id ?? 'claude');
  }, [skill?.id]);

  // Resolve readable directory for symlinked skills (skillsManager strictly rejects symlinks on read)
  const readableLocalDir = useMemo(() => {
    if (!skill?.local) return undefined;
    if (skill.local.isSymlink && skill.local.canonicalPath) {
      const parent = skill.local.canonicalPath.replace(/[\\/][^\\/]+$/, '');
      if (parent && parent !== skill.local.canonicalPath) {
        return parent;
      }
    }
    return skill.local.dirPath;
  }, [skill?.local]);

  // Load full local directory tree via Electron IPC when viewing a local skill
  useEffect(() => {
    const localDir = readableLocalDir;
    const skillId = skill?.id;
    if (
      !isDesktop ||
      !localDir ||
      !skillId ||
      isRootLevelLocalFile ||
      !window.electronAPI?.skills?.readSkillTree
    ) {
      setFetchedLocalTree(null);
      setLoadingTree(false);
      return;
    }
    let cancelled = false;
    setLoadingTree(true);
    void window.electronAPI.skills
      .readSkillTree(localDir)
      .then((res) => {
        if (cancelled) return;
        if (res.ok && Array.isArray(res.nodes) && res.nodes.length > 0) {
          setFetchedLocalTree({ skillId, nodes: res.nodes });
          setExpandedDirs(collectDirPaths(res.nodes));
          const entryName = skill?.local?.entryFileName || '';
          const defaultFile =
            res.nodes.find((n) => n.type === 'file' && n.name === entryName)?.relativePath ??
            findFirstFilePath(res.nodes) ??
            '';
          setSelectedRelPath(defaultFile);
        } else {
          setFetchedLocalTree(null);
        }
      })
      .catch(() => {
        if (!cancelled) setFetchedLocalTree(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingTree(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isDesktop, isRootLevelLocalFile, readableLocalDir, skill?.id, skill?.local?.entryFileName]);

  const remoteTreeNodes = useMemo(() => buildTreeFromPreviewFiles(previewFiles), [previewFiles]);

  const localTreeNodes = useMemo<ElectronSkillTreeNode[] | null>(() => {
    if (!skill?.local) return null;
    if (isRootLevelLocalFile && skill.local.entryFileName) {
      return [
        {
          name: skill.local.entryFileName,
          relativePath: skill.local.entryFileName,
          type: 'file',
        },
      ];
    }
    if (!fetchedLocalTree || fetchedLocalTree.skillId !== skill.id) return null;
    return fetchedLocalTree.nodes;
  }, [fetchedLocalTree, isRootLevelLocalFile, skill?.id, skill?.local]);

  const usingLocalTree = Boolean(localTreeNodes && localTreeNodes.length > 0);
  const treeNodes = usingLocalTree ? localTreeNodes! : remoteTreeNodes;

  // Ensure a default file is selected when remote tree loads
  useEffect(() => {
    if (usingLocalTree) return;
    if (remoteTreeNodes.length > 0) {
      setExpandedDirs(collectDirPaths(remoteTreeNodes));
      setSelectedRelPath((prev) => {
        if (prev && previewFiles.some((f) => f.relativePath === prev)) return prev;
        return findFirstFilePath(remoteTreeNodes) ?? '';
      });
    }
  }, [previewFiles, remoteTreeNodes, usingLocalTree]);

  // On-demand file read via readSkillFile for local directory tree, or onLoadRemoteFile for remote tree
  useEffect(() => {
    if (!selectedRelPath) {
      setLoadingFile(false);
      return;
    }

    if (usingLocalTree) {
      const localDir = readableLocalDir;
      if (!localDir) {
        setLoadingFile(false);
        return;
      }
      if (selectedRelPath === skill?.local?.entryFileName && localEntryContent) {
        setFileReadError(null);
        setLoadingFile(false);
        return;
      }
      if (Object.prototype.hasOwnProperty.call(fileContentCacheRef.current, selectedRelPath)) {
        setFileReadError(null);
        setLoadingFile(false);
        return;
      }
      if (!window.electronAPI?.skills?.readSkillFile) {
        setLoadingFile(false);
        return;
      }

      let cancelled = false;
      setLoadingFile(true);
      setFileReadError(null);
      void window.electronAPI.skills
        .readSkillFile(localDir, selectedRelPath)
        .then((res) => {
          if (cancelled) return;
          if (res.ok && typeof res.content === 'string') {
            const nextCache = { ...fileContentCacheRef.current, [selectedRelPath]: res.content };
            fileContentCacheRef.current = nextCache;
            setFileContentCache(nextCache);
          } else {
            setFileReadError(res.error || tRef.current('aiSkills.file-read-failed'));
          }
          setLoadingFile(false);
        })
        .catch(() => {
          if (!cancelled) {
            setFileReadError(tRef.current('aiSkills.file-read-failed'));
            setLoadingFile(false);
          }
        });
      return () => {
        cancelled = true;
      };
    }

    // Remote tree: fetch clicked file on-demand when not yet loaded
    if (!skill?.remote || !onLoadRemoteFile) {
      setLoadingFile(false);
      return;
    }
    const matched = previewFiles.find((f) => f.relativePath === selectedRelPath);
    if (!matched || matched.tooLarge || typeof matched.content === 'string') {
      setFileReadError(null);
      setLoadingFile(false);
      return;
    }

    let cancelled = false;
    setLoadingFile(true);
    setFileReadError(null);
    void onLoadRemoteFile(skill, selectedRelPath)
      .then((loaded) => {
        if (cancelled) return;
        if (!loaded) {
          setFileReadError(tRef.current('aiSkills.file-read-failed'));
        }
        setLoadingFile(false);
      })
      .catch(() => {
        if (!cancelled) {
          setFileReadError(tRef.current('aiSkills.file-read-failed'));
          setLoadingFile(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    localEntryContent,
    onLoadRemoteFile,
    previewFiles,
    readableLocalDir,
    selectedRelPath,
    skill,
    usingLocalTree,
  ]);

  const exactRemotePreviewFile = useMemo(
    () =>
      selectedRelPath ? previewFiles.find((f) => f.relativePath === selectedRelPath) : undefined,
    [previewFiles, selectedRelPath],
  );

  const activePreviewFile = useMemo(
    () => exactRemotePreviewFile ?? previewFiles[0],
    [exactRemotePreviewFile, previewFiles],
  );

  const remoteEntryFile = useMemo(() => {
    if (!skill?.remote) return previewFiles[0];
    return (
      previewFiles.find((f) => f.path === skill.remote!.entryPath) ??
      previewFiles.find((f) => f.relativePath.toLowerCase() === 'skill.md') ??
      previewFiles.find(
        (f) => skill.local?.entryFileName && f.relativePath === skill.local.entryFileName,
      ) ??
      previewFiles[0]
    );
  }, [previewFiles, skill?.local?.entryFileName, skill?.remote]);

  const entryDocumentContent = useMemo(() => {
    if (skill?.local) {
      return localEntryContent || skill.local.content || '';
    }
    return remoteEntryFile?.content ?? '';
  }, [localEntryContent, remoteEntryFile?.content, skill?.local]);

  const canonicalEntryRelPath = useMemo(() => {
    if (skill?.local?.entryFileName) return skill.local.entryFileName;
    if (remoteEntryFile?.relativePath) return remoteEntryFile.relativePath;
    return 'SKILL.md';
  }, [remoteEntryFile?.relativePath, skill?.local?.entryFileName]);

  const isViewingSecondaryFile = useMemo(() => {
    if (activeTab !== 'preview' || !selectedRelPath) return false;
    return selectedRelPath.toLowerCase() !== canonicalEntryRelPath.toLowerCase();
  }, [activeTab, canonicalEntryRelPath, selectedRelPath]);

  const isCurrentFileTooLarge = Boolean(!usingLocalTree && exactRemotePreviewFile?.tooLarge);

  const currentFileContent = useMemo(() => {
    if (loadingFile || fileReadError || isCurrentFileTooLarge) {
      return '';
    }
    if (usingLocalTree) {
      if (!selectedRelPath) return '';
      if (Object.prototype.hasOwnProperty.call(fileContentCache, selectedRelPath)) {
        return fileContentCache[selectedRelPath];
      }
      if (selectedRelPath === skill?.local?.entryFileName) {
        return localEntryContent;
      }
      return '';
    }
    if (selectedRelPath) {
      return exactRemotePreviewFile?.content ?? '';
    }
    return activePreviewFile?.content || localEntryContent || '';
  }, [
    activePreviewFile?.content,
    exactRemotePreviewFile?.content,
    fileContentCache,
    fileReadError,
    isCurrentFileTooLarge,
    loadingFile,
    localEntryContent,
    selectedRelPath,
    skill?.local?.entryFileName,
    usingLocalTree,
  ]);

  const canCopyCurrentFile = Boolean(
    !loadingFile && !fileReadError && !isCurrentFileTooLarge && currentFileContent,
  );

  const remoteEntryContent = useMemo(() => {
    return remoteEntryFile?.content ?? '';
  }, [remoteEntryFile?.content]);

  const diffTooLarge = useMemo(() => {
    if (!skill?.remote || !skill?.local || !remoteEntryContent) return false;
    return isDiffTooLarge(localEntryContent, remoteEntryContent);
  }, [skill?.remote, skill?.local, localEntryContent, remoteEntryContent]);

  const diffLines = useMemo(() => {
    if (!skill?.remote || !skill?.local || !remoteEntryContent || diffTooLarge) return [];
    return computeSkillLineDiff(localEntryContent, remoteEntryContent);
  }, [skill?.remote, skill?.local, localEntryContent, remoteEntryContent, diffTooLarge]);

  const handleCopy = async () => {
    if (!canCopyCurrentFile) return;
    try {
      await navigator.clipboard.writeText(currentFileContent);
      toast(t('aiSkills.copied'), 'success');
    } catch {
      toast(t('aiSkills.copy-failed'), 'error');
    }
  };

  const notifyLocalChanged = useCallback(() => {
    if (onSkillMutated) {
      onSkillMutated();
      return;
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('gsm:skills-local-changed'));
    }
  }, [onSkillMutated]);

  const collectWritableInstances = useCallback((targetSkill: UnifiedSkillItem) => {
    const instances =
      targetSkill.localInstances && targetSkill.localInstances.length > 0
        ? targetSkill.localInstances.filter((inst) => !inst.isReadOnly)
        : targetSkill.local && !targetSkill.local.isReadOnly
          ? [
              {
                id: targetSkill.local.id,
                rootId: targetSkill.local.rootId,
                rootLabel: targetSkill.local.rootLabel,
                rootDir: targetSkill.local.rootDir,
                dirPath: targetSkill.local.dirPath,
                entryFilePath: targetSkill.local.entryFilePath,
                entryFileName: targetSkill.local.entryFileName,
                enabled: targetSkill.local.enabled !== false,
                isManaged: targetSkill.local.isManaged,
                isReadOnly: targetSkill.local.isReadOnly,
                disabledId: targetSkill.local.disabledId,
                contentHash: targetSkill.local.contentHash,
                updatedAt: targetSkill.local.updatedAt,
              },
            ]
          : [];
    return instances;
  }, []);

  const toMutationTarget = useCallback(
    (
      targetSkill: UnifiedSkillItem,
      inst: ReturnType<typeof collectWritableInstances>[number],
    ): ElectronSkillMutationTarget => ({
      dirPath: inst.dirPath,
      filePath: inst.entryFilePath,
      fileName: inst.entryFileName,
      scope: inst.rootId,
      relativePath:
        inst.entryFilePath === targetSkill.local?.entryFilePath
          ? targetSkill.local.files[0]
          : inst.entryFileName,
      name: targetSkill.name,
      sourceRepo: targetSkill.sourceRepo,
      disabledId: inst.disabledId,
    }),
    [],
  );

  const handleToggleEnabled = useCallback(async () => {
    if (!skill?.local || !isDesktop || !window.electronAPI?.skills?.setSkillEnabled) return;
    const nextEnabled = skill.local.enabled === false;
    const targets = collectWritableInstances(skill)
      .filter((inst) => (inst.enabled !== false) !== nextEnabled)
      .map((inst) => toMutationTarget(skill, inst));
    if (targets.length === 0) return;
    setTogglingEnabled(true);
    try {
      const res = await window.electronAPI.skills.setSkillEnabled(
        targets.length === 1 ? targets[0] : targets,
        nextEnabled,
      );
      if (res.ok) {
        toast(
          nextEnabled ? t('aiSkills.enable-success') : t('aiSkills.disable-success'),
          'success',
        );
        notifyLocalChanged();
      } else {
        toast(res.error || t('aiSkills.toggle-enabled-failed'), 'error');
      }
    } catch {
      toast(t('aiSkills.toggle-enabled-failed'), 'error');
    } finally {
      setTogglingEnabled(false);
    }
  }, [collectWritableInstances, isDesktop, notifyLocalChanged, skill, t, toMutationTarget, toast]);

  const handleDeleteSkill = useCallback(async () => {
    if (!skill?.local || !isDesktop || !window.electronAPI?.skills?.deleteSkill) return;
    const targets = collectWritableInstances(skill).map((inst) => toMutationTarget(skill, inst));
    if (targets.length === 0) return;
    const confirmed = await confirm(
      t('aiSkills.delete-confirm-title'),
      t('aiSkills.delete-confirm-message', { name: skill.name }),
      { type: 'danger', confirmText: t('aiSkills.delete-with-backup') },
    );
    if (!confirmed) return;
    setDeletingSkill(true);
    try {
      const res = await window.electronAPI.skills.deleteSkill(
        targets.length === 1 ? targets[0] : targets,
      );
      if (res.ok) {
        const snapshotIds = (res.snapshotIds ?? []).filter(
          (id): id is string => typeof id === 'string' && id.trim().length > 0,
        );
        const undoAction =
          snapshotIds.length > 0
            ? {
                duration: 8000,
                action: {
                  label: t('aiSkills.undo-delete'),
                  onClick: () => {
                    if (onUndoDelete) {
                      void onUndoDelete(snapshotIds);
                      return;
                    }
                    void (async () => {
                      if (!window.electronAPI?.skills?.rollback) return;
                      let restored = 0;
                      for (const snapshotId of snapshotIds) {
                        const rollbackRes = await window.electronAPI.skills.rollback(snapshotId);
                        if (rollbackRes.ok) restored += 1;
                      }
                      if (restored > 0) {
                        toast(
                          tRef.current('aiSkills.undo-delete-success', { count: restored }),
                          'success',
                        );
                        notifyLocalChanged();
                      } else {
                        toast(tRef.current('aiSkills.rollback-failed'), 'error');
                      }
                    })();
                  },
                },
              }
            : undefined;
        toast(t('aiSkills.delete-success'), 'success', undoAction);
        notifyLocalChanged();
        onClose();
      } else {
        toast(res.error || t('aiSkills.delete-failed'), 'error');
      }
    } catch {
      toast(t('aiSkills.delete-failed'), 'error');
    } finally {
      setDeletingSkill(false);
    }
  }, [
    collectWritableInstances,
    confirm,
    isDesktop,
    notifyLocalChanged,
    onClose,
    onUndoDelete,
    skill,
    t,
    toMutationTarget,
    toast,
  ]);

  const toggleDirExpanded = (relPath: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(relPath)) {
        next.delete(relPath);
      } else {
        next.add(relPath);
      }
      return next;
    });
  };

  const renderTreeNodes = (nodes: ElectronSkillTreeNode[], depth = 0): React.ReactNode =>
    nodes.map((node) => {
      if (node.type === 'dir') {
        const isExpanded = expandedDirs.has(node.relativePath);
        return (
          <div key={node.relativePath}>
            <button
              type="button"
              onClick={() => toggleDirExpanded(node.relativePath)}
              aria-expanded={isExpanded}
              className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-caption text-secondary hover:bg-fill-hover"
              style={{ paddingLeft: `${depth * 12 + 6}px` }}
            >
              {isExpanded ? (
                <ChevronDown className="size-3 shrink-0 text-tertiary" />
              ) : (
                <ChevronRight className="size-3 shrink-0 text-tertiary" />
              )}
              {isExpanded ? (
                <FolderOpen className="size-3.5 shrink-0 text-accent-text" />
              ) : (
                <Folder className="size-3.5 shrink-0 text-tertiary" />
              )}
              <span className="truncate font-mono">{node.name}</span>
            </button>
            {isExpanded && node.children && renderTreeNodes(node.children, depth + 1)}
          </div>
        );
      }

      const isSelected = selectedRelPath === node.relativePath;
      const isMd = isMarkdownFile(node.name);
      return (
        <button
          key={node.relativePath}
          type="button"
          onClick={() => setSelectedRelPath(node.relativePath)}
          aria-current={isSelected ? 'true' : undefined}
          className={`flex w-full items-center justify-between gap-1 rounded px-1.5 py-1 text-left text-caption transition-colors ${
            isSelected
              ? 'bg-accent-solid/15 font-medium text-accent-text'
              : 'text-foreground hover:bg-fill-hover'
          }`}
          style={{ paddingLeft: `${depth * 12 + 18}px` }}
          title={node.relativePath}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            {isMd ? (
              <FileText className="size-3.5 shrink-0 text-tertiary" />
            ) : (
              <FileCode2 className="size-3.5 shrink-0 text-tertiary" />
            )}
            <span className="truncate font-mono">{node.name}</span>
          </span>
          {node.tooLarge && (
            <span className="shrink-0 text-[10px] text-warning">{t('aiSkills.file-large')}</span>
          )}
        </button>
      );
    });

  const isLocalEnabled = skill?.local ? skill.local.enabled !== false : true;
  const canMutateLocal = Boolean(isDesktop && skill?.local && !skill.local.isReadOnly);
  const currentFileIsMarkdown = isMarkdownFile(
    selectedRelPath || skill?.local?.entryFileName || '',
  );

  return (
    <Sheet open={Boolean(skill)} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        closeLabel={t('syncModeChoiceModal.close')}
        aria-describedby={undefined}
        style={{ width: `min(92vw, ${drawerWidth}px)` }}
        className="flex max-w-none sm:max-w-none flex-col gap-0 p-0"
        data-testid="skill-preview-drawer"
      >
        {/* Left-edge drag resize handle (desktop) */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t('aiSkills.resize-drawer')}
          onPointerDown={handleResizePointerDown}
          data-testid="skill-drawer-resize-handle"
          className={`absolute inset-y-0 left-0 z-20 w-1.5 cursor-col-resize transition-colors hover:bg-accent-solid/40 ${
            resizingDrawer ? 'bg-accent-solid/60' : ''
          }`}
        />
        <SkillPreviewErrorBoundary resetKey={skill?.id} onClose={onClose}>
          {skill && (
            <>
              <SheetHeader className="border-b border-subtle px-5 py-4 pr-12">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <SheetTitle className="truncate text-title-sm font-semibold text-foreground">
                      {skill.name}
                    </SheetTitle>
                    <Badge variant="secondary" className="shrink-0 text-caption">
                      {t(`aiSkills.status-${skill.status}`)}
                    </Badge>
                    {skill.local && (
                      <Badge
                        variant={isLocalEnabled ? 'success' : 'secondary'}
                        className="shrink-0 text-caption"
                        data-testid="skill-enabled-badge"
                      >
                        {isLocalEnabled
                          ? t('aiSkills.state-enabled')
                          : t('aiSkills.state-disabled')}
                      </Badge>
                    )}
                  </div>

                  {/* S1 Header Quick Actions: Enable/Disable, Backup+Delete, Sync to Tools */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {canMutateLocal && (
                      <>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={togglingEnabled || deletingSkill}
                          onClick={() => void handleToggleEnabled()}
                          data-testid="skill-toggle-enabled-btn"
                        >
                          {togglingEnabled ? (
                            <LoaderCircle className="size-3.5 animate-spin" />
                          ) : isLocalEnabled ? (
                            <PowerOff className="size-3.5 text-warning" />
                          ) : (
                            <Power className="size-3.5 text-success" />
                          )}
                          <span>
                            {isLocalEnabled
                              ? t('aiSkills.disable-skill')
                              : t('aiSkills.enable-skill')}
                          </span>
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="border-destructive/40 text-destructive hover:bg-destructive-tint/40"
                          disabled={deletingSkill || togglingEnabled}
                          title={t('aiSkills.delete-backup-hint')}
                          onClick={() => void handleDeleteSkill()}
                          data-testid="skill-delete-btn"
                        >
                          {deletingSkill ? (
                            <LoaderCircle className="size-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="size-3.5" />
                          )}
                          <span>{t('aiSkills.delete-skill')}</span>
                        </Button>
                      </>
                    )}
                    {isDesktop && skill.remote && (
                      <Button
                        type="button"
                        size="sm"
                        variant="primary"
                        onClick={() => setActiveTab('sync')}
                      >
                        <Download className="size-3.5" />
                        <span>{t('aiSkills.sync-to-tools')}</span>
                      </Button>
                    )}
                  </div>
                </div>

                {skill.sourceRepo && (
                  <div className="mt-1 flex items-center gap-2 text-caption text-tertiary">
                    <span className="font-mono">{skill.sourceRepo}</span>
                    {skill.remote?.repoHtmlUrl && (
                      <a
                        href={skill.remote.repoHtmlUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-0.5 text-accent-text hover:underline"
                      >
                        <ExternalLink className="size-3" />
                        <span>GitHub</span>
                      </a>
                    )}
                  </div>
                )}
              </SheetHeader>

              {/* Drawer Tab Bar */}
              <div className="flex items-center justify-between border-b border-subtle px-5 py-2">
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant={activeTab === 'preview' ? 'primary' : 'ghost'}
                    aria-pressed={activeTab === 'preview'}
                    onClick={() => setActiveTab('preview')}
                  >
                    {t('aiSkills.tab-preview')}
                  </Button>
                  {isDesktop && (
                    <Button
                      type="button"
                      size="sm"
                      variant={activeTab === 'sync' ? 'primary' : 'ghost'}
                      aria-pressed={activeTab === 'sync'}
                      onClick={() => setActiveTab('sync')}
                    >
                      <GitCompare className="size-3.5" />
                      <span>{t('aiSkills.tab-local-sync')}</span>
                    </Button>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  {isViewingSecondaryFile && (
                    <span
                      className="rounded bg-sunken px-2 py-0.5 text-[11px] text-tertiary"
                      data-testid="skill-analyze-entry-scope-hint"
                    >
                      {t('aiSkills.analyze-entry-scope-badge')}
                    </span>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={isAnalyzing}
                    title={
                      isViewingSecondaryFile
                        ? t('aiSkills.analyze-entry-only-hint')
                        : t('aiSkills.analyze-single')
                    }
                    onClick={() => onAnalyze(skill, entryDocumentContent || undefined)}
                    data-testid="skill-drawer-analyze-btn"
                  >
                    {isAnalyzing ? (
                      <LoaderCircle className="size-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="size-3.5 text-accent-text" />
                    )}
                    <span>{t('aiSkills.analyze-single')}</span>
                  </Button>
                </div>
              </div>

              {/* Body */}
              <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4">
                {/* AI Summary & Tags */}
                <div className="shrink-0 space-y-2 rounded-md border border-subtle bg-sunken/50 p-3">
                  <p className="text-label-sm text-foreground">{skill.description}</p>
                  {skill.aiAnalysis?.tags && skill.aiAnalysis.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {skill.aiAnalysis.tags.map((tag) => (
                        <Badge key={tag} variant="secondary" className="text-caption">
                          {tag}
                        </Badge>
                      ))}
                    </div>
                  )}
                  {skill.status === 'local_only' && skill.sourceRepo && (
                    <div className="pt-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={isStarring}
                        onClick={() => onQuickStar(skill.sourceRepo!)}
                      >
                        <Star className="size-3.5" />
                        <span>{t('aiSkills.quick-star-repo', { repo: skill.sourceRepo })}</span>
                      </Button>
                    </div>
                  )}
                </div>

                {loadingPreview && !usingLocalTree ? (
                  <div className="flex items-center justify-center py-12 text-label-sm text-tertiary">
                    <LoaderCircle className="mr-2 size-4 animate-spin" />
                    <span>{t('aiSkills.loading-preview')}</span>
                  </div>
                ) : activeTab === 'preview' ? (
                  /* S1 Dual-Pane Layout: Left ~220px Collapsible Tree + Right Content Preview */
                  <div
                    className="flex min-h-[380px] flex-1 overflow-hidden rounded-md border border-subtle bg-paper"
                    data-testid="skill-dual-pane"
                  >
                    <aside
                      className="w-[220px] shrink-0 overflow-y-auto border-r border-subtle bg-sunken/30 p-2"
                      data-testid="skill-directory-tree"
                    >
                      <div className="mb-1.5 flex items-center justify-between px-1.5 text-[11px] font-medium text-tertiary">
                        <span>{t('aiSkills.file-tree-title')}</span>
                        {loadingTree && <LoaderCircle className="size-3 animate-spin" />}
                      </div>
                      {treeNodes.length > 0 ? (
                        <div className="space-y-0.5">{renderTreeNodes(treeNodes)}</div>
                      ) : (
                        <div className="px-1.5 py-4 text-caption text-tertiary">
                          {t('aiSkills.empty-preview')}
                        </div>
                      )}
                    </aside>

                    <div className="flex min-w-0 flex-1 flex-col">
                      <div className="flex items-center justify-between gap-2 border-b border-subtle bg-sunken/20 px-3 py-1.5">
                        <span className="truncate font-mono text-caption text-secondary">
                          {selectedRelPath || skill.local?.entryFileName || 'SKILL.md'}
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          {currentFileIsMarkdown && (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-6 px-2 text-caption"
                              aria-pressed={rawViewMode}
                              onClick={() => setRawViewMode((v) => !v)}
                            >
                              <Code2 className="size-3" />
                              <span>
                                {rawViewMode
                                  ? t('aiSkills.view-rendered')
                                  : t('aiSkills.view-source')}
                              </span>
                            </Button>
                          )}
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-6 px-2 text-caption"
                            disabled={!canCopyCurrentFile}
                            onClick={() => void handleCopy()}
                            data-testid="skill-file-copy-btn"
                          >
                            <Copy className="size-3" />
                            <span>{t('aiSkills.copy')}</span>
                          </Button>
                        </div>
                      </div>

                      <div className="min-h-0 flex-1 overflow-auto p-3.5">
                        {loadingFile ? (
                          <div className="flex items-center justify-center py-12 text-label-sm text-tertiary">
                            <LoaderCircle className="mr-2 size-4 animate-spin" />
                            <span>{t('aiSkills.loading-preview')}</span>
                          </div>
                        ) : isCurrentFileTooLarge ? (
                          <div
                            className="flex flex-col items-start gap-2 rounded-md border border-warning/30 bg-warning-tint/40 p-3.5 text-caption text-warning"
                            data-testid="skill-file-too-large-warning"
                          >
                            <div className="flex items-center gap-1.5 font-medium">
                              <AlertTriangle className="size-4 shrink-0" />
                              <span>{t('aiSkills.file-too-large')}</span>
                            </div>
                            {skill.remote?.repoHtmlUrl && (
                              <a
                                href={skill.remote.repoHtmlUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-accent-text underline"
                              >
                                <ExternalLink className="size-3" />
                                <span>{t('aiSkills.open-on-github')}</span>
                              </a>
                            )}
                          </div>
                        ) : fileReadError ? (
                          <div className="rounded-md border border-warning/30 bg-warning-tint/40 p-3 text-caption text-warning">
                            {fileReadError}
                          </div>
                        ) : !currentFileContent ? (
                          <div className="py-8 text-center text-caption text-tertiary">
                            {t('aiSkills.empty-preview')}
                          </div>
                        ) : currentFileIsMarkdown && !rawViewMode ? (
                          <MarkdownRenderer
                            content={stripLeadingFrontmatter(currentFileContent)}
                            fontSize="small"
                          />
                        ) : (
                          <pre className="font-mono text-caption leading-5 text-foreground whitespace-pre-wrap wrap-break-word">
                            {currentFileContent}
                          </pre>
                        )}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {skill.local &&
                      (() => {
                        const isQuarantined =
                          skill.local.enabled === false &&
                          Boolean(skill.local.originalDir) &&
                          normalizeComparablePath(skill.local.originalDir) !==
                            normalizeComparablePath(skill.local.dirPath);
                        return (
                          <div className="flex items-center justify-between gap-2 rounded-md border border-subtle bg-paper px-3 py-2 text-caption">
                            <div className="min-w-0 space-y-0.5">
                              <div className="font-medium text-foreground">
                                {isQuarantined
                                  ? t('aiSkills.quarantine-path-label')
                                  : t('aiSkills.local-path-label')}{' '}
                                ({skill.local.rootLabel})
                              </div>
                              <div
                                className="truncate font-mono text-tertiary"
                                title={skill.local.dirPath}
                                data-testid="skill-local-dir-path"
                              >
                                {skill.local.dirPath}
                              </div>
                              {isQuarantined && skill.local.originalDir && (
                                <div
                                  className="truncate font-mono text-[11px] text-tertiary"
                                  title={skill.local.originalDir}
                                  data-testid="skill-original-dir-path"
                                >
                                  {t('aiSkills.original-path-label')}: {skill.local.originalDir}
                                </div>
                              )}
                            </div>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => onOpenDir(skill.local!.dirPath)}
                              data-testid="skill-open-dir-btn"
                            >
                              <FolderOpen className="size-3.5" />
                              <span>
                                {isQuarantined
                                  ? t('aiSkills.open-quarantine-folder')
                                  : t('aiSkills.open-folder')}
                              </span>
                            </Button>
                          </div>
                        );
                      })()}

                    {/* Agent Injection Management Panel */}
                    {canMutateLocal && onToggleAgentInjection && skill?.local && (
                      <div
                        className="space-y-2 rounded-md border border-subtle bg-paper p-3"
                        data-testid="agent-injection-panel"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-label-sm font-medium text-foreground">
                            {t('aiSkills.agent-injection-title')}
                          </span>
                          <span className="text-caption text-tertiary">
                            {t('aiSkills.agent-injection-hint')}
                          </span>
                        </div>
                        <div className="divide-y divide-subtle rounded border border-subtle bg-sunken/30">
                          {AGENT_TARGETS.map((agent) => {
                            const instance = skill.localInstances?.find(
                              (inst) => inst.rootId === agent.id,
                            );
                            const isInjected = Boolean(instance && instance.enabled !== false);
                            const isToggling = togglingAgentKey === `${skill.id}:${agent.id}`;
                            return (
                              <div
                                key={agent.id}
                                className="flex items-center justify-between gap-2 px-3 py-2 text-caption"
                                data-testid={`agent-injection-row-${agent.id}`}
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <span className="font-medium text-foreground">
                                      {agent.label}
                                    </span>
                                    {isInjected && (
                                      <Badge variant="success" className="text-[10px]">
                                        {t('aiSkills.agent-injected')}
                                      </Badge>
                                    )}
                                    {instance?.isSymlink && (
                                      <Badge
                                        variant="secondary"
                                        className="inline-flex items-center gap-0.5 text-[10px]"
                                      >
                                        <Link2 className="size-2.5" />
                                        <span>{t('aiSkills.agent-mode-symlink')}</span>
                                      </Badge>
                                    )}
                                  </div>
                                  <div className="truncate font-mono text-[11px] text-tertiary">
                                    {instance?.dirPath || agent.pathHint}
                                  </div>
                                </div>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant={isInjected ? 'outline' : 'secondary'}
                                  className="h-7 shrink-0 px-2.5 text-caption"
                                  disabled={Boolean(togglingAgentKey)}
                                  onClick={() =>
                                    onToggleAgentInjection(skill, agent.id, !isInjected)
                                  }
                                  data-testid={`agent-injection-toggle-${agent.id}`}
                                >
                                  {isToggling ? (
                                    <LoaderCircle className="size-3 animate-spin" />
                                  ) : isInjected ? (
                                    t('aiSkills.agent-uninject')
                                  ) : (
                                    t('aiSkills.agent-inject')
                                  )}
                                </Button>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Aggregated Remote Sources */}
                    {skill.remoteSources && skill.remoteSources.length > 1 && (
                      <div
                        className="space-y-1.5 rounded-md border border-subtle bg-paper p-3"
                        data-testid="aggregated-remote-sources"
                      >
                        <div className="text-caption font-medium text-foreground">
                          {t('aiSkills.remote-sources-title', {
                            count: skill.remoteSources.length,
                          })}
                        </div>
                        <div className="space-y-1">
                          {skill.remoteSources.map((src) => (
                            <div
                              key={`${src.repoFullName}:${src.rootPath || src.entryPath}`}
                              className="flex items-center justify-between gap-2 rounded bg-sunken/40 px-2.5 py-1.5 text-caption"
                            >
                              <span className="truncate font-mono text-secondary">
                                {src.repoFullName}
                                {src.rootPath ? ` / ${src.rootPath}` : ''}
                              </span>
                              {src.repoHtmlUrl && (
                                <a
                                  href={src.repoHtmlUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex shrink-0 items-center gap-0.5 text-accent-text hover:underline"
                                >
                                  <ExternalLink className="size-3" />
                                  <span>GitHub</span>
                                </a>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {skill.remote && (
                      <div className="space-y-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-label-sm font-medium text-foreground">
                            {t('aiSkills.target-directory')}
                          </span>
                          <Select value={targetRootId} onValueChange={setTargetRootId}>
                            <SelectTrigger className="h-8 w-56 text-label-sm">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {availableRoots.map((root) => (
                                <SelectItem key={root.id} value={root.id}>
                                  {root.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <Button
                            type="button"
                            size="sm"
                            variant="primary"
                            disabled={isSyncing}
                            onClick={() => onInstallOrSync(skill, targetRootId)}
                          >
                            {isSyncing ? (
                              <LoaderCircle className="size-3.5 animate-spin" />
                            ) : (
                              <Download className="size-3.5" />
                            )}
                            <span>
                              {skill.local
                                ? t('aiSkills.update-local')
                                : t('aiSkills.install-to-local')}
                            </span>
                          </Button>
                        </div>

                        {diffTooLarge ? (
                          <div className="flex items-center gap-2 rounded-md border border-warning/30 bg-warning-tint/40 p-3 text-caption text-warning">
                            <AlertTriangle className="size-4 shrink-0" />
                            <span>{t('aiSkills.diff-too-large')}</span>
                          </div>
                        ) : (
                          diffLines.length > 0 && (
                            <div>
                              <p className="mb-1.5 text-caption font-medium text-secondary">
                                {t('aiSkills.diff-preview')}
                              </p>
                              <pre className="max-h-72 overflow-auto rounded-md border border-subtle bg-sunken p-3 font-mono text-caption leading-5">
                                {diffLines.slice(0, 200).map((line, index) => (
                                  <div
                                    key={index}
                                    className={
                                      line.type === 'add'
                                        ? 'bg-success-tint/50 text-success'
                                        : line.type === 'remove'
                                          ? 'bg-destructive-tint/50 text-destructive'
                                          : 'text-secondary'
                                    }
                                  >
                                    {line.type === 'add'
                                      ? '+ '
                                      : line.type === 'remove'
                                        ? '- '
                                        : '  '}
                                    {line.text}
                                  </div>
                                ))}
                              </pre>
                            </div>
                          )
                        )}
                      </div>
                    )}

                    {backups.length > 0 && (
                      <div className="flex items-center justify-between rounded-md border border-subtle bg-sunken/40 px-3 py-2">
                        <div className="text-caption text-secondary">
                          {t('aiSkills.backups-available', { count: backups.length })}
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={isRollingBack}
                          onClick={() => onRollback(skill, backups[0]?.id)}
                        >
                          <RotateCcw className="size-3.5" />
                          <span>{t('aiSkills.rollback')}</span>
                        </Button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </SkillPreviewErrorBoundary>
      </SheetContent>
    </Sheet>
  );
};

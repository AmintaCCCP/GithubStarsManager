import { useT } from '../i18n/useT';
import { formatDate, formatNumber, parseValidDate } from '../i18n/format';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';
import { ScrollableRegion } from './ui/scrollable-region';
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './ui/table';
import { DocumentSkeleton } from './ui/skeleton';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { highlightCode, highlightCodeSync } from '../lib/highlightCore';
import {
  AlignLeft,
  Bot,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  ClipboardCheck,
  Columns2,
  Copy,
  ExternalLink,
  FileCode2,
  Folder,
  FolderInput,
  HardDrive,
  History,
  LoaderCircle,
  PenLine,
  Plus,
  RefreshCw,
  RotateCcw,
  Rows3,
  StarOff,
  Tag,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { Modal } from './Modal';
import { AISetupIndicatorDot, AISetupPopover } from './AISetupPopover';
import MarkdownRenderer from './MarkdownRenderer';
import MermaidBlock from './MermaidBlock';
import { SandboxedSvgPreview } from '../features/gists/components/SandboxedSvgPreview';
import type { AIConfigStatus } from '../utils/configGuards';
import type { Gist, GistFile, GistFolder } from '../types';
import type { GistRevisionSnapshot, GistRevisionSummary } from '../types/gistExtensions';
import {
  extractDescriptionTags,
  getGistTitle,
  inferGistCodeLanguage,
  isLocalGist,
} from '../utils/gistUtils';
import { flattenFolderTreeOptions } from '../utils/gistFolderUtils';
import { computeLineDiff } from '../utils/gistDiff';
import { safeWriteText } from '../utils/clipboardUtils';
import { useAppStore } from '../store/useAppStore';
import { useGistActions } from '../features/gists/hooks/useGistActions';
import { useGistTemplatePreview } from '../features/gists/hooks/useGistTemplatePreview';
import { useDialog } from '../hooks/useDialog';
import { isAbortError, useUserFacingError } from '../utils/userFacingError';
import 'highlight.js/styles/github.min.css';

export interface GistDetailModalProps {
  gist: Gist | null;
  isOpen: boolean;
  onClose: () => void;
  isMine?: boolean;
  isAnalyzing?: boolean;
  isMutating?: boolean;
  aiConfigStatus?: AIConfigStatus;
  customTags?: string[];
  onAddTag?: (gistId: string, tag: string) => void;
  onRemoveTag?: (gistId: string, tag: string) => void;
  onTagClick?: (tag: string) => void;
  onAnalyze?: (gist: Gist) => void | Promise<void>;
  onEdit?: (gist: Gist) => void;
  onUnstar?: (gist: Gist) => void | Promise<void>;
  onDelete?: (gist: Gist) => void | Promise<void>;
  folderId?: string | null;
  folderPath?: string | null;
  folders?: GistFolder[];
  onFolderClick?: (folderId: string) => void;
  onMoveToFolder?: (gistId: string, folderId: string | null) => void | Promise<void>;
  onPublishToGist?: (gist: Gist, isPublic: boolean) => void | Promise<void>;
  hasGitHubToken?: boolean;
}

interface HighlightedCodeProps {
  file: GistFile;
  displayContent?: string;
  fetchRaw: (rawUrl: string, signal: AbortSignal) => Promise<string>;
  onContentLoaded?: (filename: string, content: string, rawUrl?: string) => void;
}

const HighlightedCode: React.FC<HighlightedCodeProps> = ({
  file,
  displayContent,
  fetchRaw,
  onContentLoaded,
}) => {
  const language = inferGistCodeLanguage(file.filename, file.language);
  const t = useT('gists');
  const resolveError = useUserFacingError();

  // 需要按需从 raw_url 拉取完整内容的场景：
  // 1. file.truncated === true：详情 API 标记文件已截断（>1MB），content 仅是部分内容
  // 2. 详情 API 502 降级后用列表缓存数据打开（列表 API 不返回 content，但返回 raw_url）
  const needsRawFetch = (!!file.truncated || !file.content) && !!file.raw_url;
  const [rawContent, setRawContent] = useState<string | null>(null);
  const [rawError, setRawError] = useState<string | null>(null);
  const [isLoadingRaw, setIsLoadingRaw] = useState(false);
  const [retryTick, setRetryTick] = useState(0);
  const onContentLoadedRef = useRef(onContentLoaded);

  // rawContent 来自 raw_url，始终比 file.content（可能是 API 截断的部分内容）更完整。
  const rawOrFileContent = rawContent ?? file.content ?? '';
  const content = displayContent !== undefined ? displayContent : rawOrFileContent;

  useEffect(() => {
    onContentLoadedRef.current = onContentLoaded;
  }, [onContentLoaded]);

  useEffect(() => {
    if (!needsRawFetch || !file.raw_url) return;
    const controller = new AbortController();

    setIsLoadingRaw(true);
    setRawError(null);
    const doFetch = async () => {
      try {
        // 无 token 时由 hook 抛出原文案错误，catch 落 rawError 后与原直写渲染一致
        const text = await fetchRaw(file.raw_url!, controller.signal);
        if (controller.signal.aborted) return;
        setRawContent(text);
        onContentLoadedRef.current?.(file.filename, text, file.raw_url);
      } catch (err) {
        if (controller.signal.aborted) return;
        if (isAbortError(err)) {
          setRawError(t('gistDetailModal.loading-cancelled'));
          return;
        }
        console.error('Failed to fetch raw gist file:', err);
        setRawError(resolveError(err, { fallback: t('gistDetailModal.load-failed') }));
      } finally {
        if (!controller.signal.aborted) setIsLoadingRaw(false);
      }
    };
    doFetch();

    return () => controller.abort();
    // retryTick 用于手动触发重试；file.raw_url/filename 变化时也会重新拉取。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsRawFetch, file.raw_url, file.filename, retryTick, fetchRaw]);

  const [highlightedHtml, setHighlightedHtml] = useState<string | null>(
    () => highlightCodeSync(content, language)?.html ?? null,
  );

  useEffect(() => {
    const syncResult = highlightCodeSync(content, language);
    if (syncResult) {
      setHighlightedHtml(syncResult.html);
      return;
    }
    setHighlightedHtml(null);
    let cancelled = false;
    void highlightCode(content, language).then((result) => {
      if (!cancelled) {
        setHighlightedHtml(result.html);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [content, language]);

  if (isLoadingRaw) {
    return (
      <div className="rounded-md border border-subtle bg-sunken px-6 py-4">
        <DocumentSkeleton label={t('gistDetailModal.loading-file-content')} />
      </div>
    );
  }

  if (needsRawFetch && rawError) {
    return (
      <div className="flex flex-col items-center justify-center rounded-md border border-subtle bg-sunken p-8">
        <CircleAlert className="mb-3 size-8 stroke-[1.5] text-tertiary" />
        <p className="mb-4 max-w-md text-center text-label text-secondary">{rawError}</p>
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            setRawContent(null);
            setRetryTick((tick) => tick + 1);
          }}
          className="gap-1.5"
        >
          <RefreshCw className="size-3.5" />
          {t('gistDetailModal.retry')}
        </Button>
      </div>
    );
  }

  return (
    <ScrollableRegion
      as="pre"
      aria-label={t('gistDetailModal.code-region', { name: file.filename })}
      className="max-h-[60vh] overflow-auto whitespace-pre-wrap wrap-anywhere rounded-md border border-subtle bg-sunken p-4 text-mono-ui leading-6"
    >
      <code
        className={`language-${language} hljs whitespace-pre-wrap wrap-anywhere font-mono text-foreground`}
        dangerouslySetInnerHTML={highlightedHtml ? { __html: highlightedHtml } : undefined}
      >
        {highlightedHtml ? undefined : content || ''}
      </code>
    </ScrollableRegion>
  );
};

export const GistDetailModal: React.FC<GistDetailModalProps> = ({
  gist,
  isOpen,
  onClose,
  isMine = false,
  isAnalyzing = false,
  isMutating = false,
  aiConfigStatus,
  customTags = [],
  onAddTag,
  onRemoveTag,
  onTagClick,
  onAnalyze,
  onEdit,
  onUnstar,
  onDelete,
  folderId = null,
  folderPath = null,
  folders = [],
  onFolderClick,
  onMoveToFolder,
  onPublishToGist,
  hasGitHubToken = true,
}) => {
  const updateGist = useAppStore((state) => state.updateGist);
  const language = useAppStore((state) => state.language);
  const { fetchGistFileRaw, fetchGistCommits, fetchGistRevision } = useGistActions();
  const { toast } = useDialog();
  const resolveError = useUserFacingError();
  const [activeFilename, setActiveFilename] = useState<string>('');
  const [activeTab, setActiveTab] = useState<'files' | 'history'>('files');
  const [tagInput, setTagInput] = useState('');
  const [commits, setCommits] = useState<GistRevisionSummary[]>([]);
  const [commitsLoading, setCommitsLoading] = useState(false);
  const [commitsError, setCommitsError] = useState<string | null>(null);
  const [selectedCommitSha, setSelectedCommitSha] = useState<string | null>(null);
  const [revisionSnapshots, setRevisionSnapshots] = useState<Record<string, GistRevisionSnapshot>>(
    {},
  );
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [historyFilename, setHistoryFilename] = useState<string>('');
  const [diffMode, setDiffMode] = useState<'split' | 'unified'>('split');
  const [loadedContents, setLoadedContents] = useState<Record<string, string>>({});
  const previousGistIdRef = useRef<Gist['id'] | null>(null);
  const previousGistUpdatedAtRef = useRef<Gist['updated_at'] | null>(null);
  const forceRefreshCommitsRef = useRef(false);
  const t = useT('gists');

  const files = useMemo(() => Object.values(gist?.files || {}), [gist]);
  const activeFile = files.find((file) => file.filename === activeFilename) || files[0];
  const loadedContentKey =
    gist && activeFile ? `${gist.id}:${activeFile.filename}:${activeFile.raw_url ?? ''}` : null;
  const loadedActiveContent = loadedContentKey ? loadedContents[loadedContentKey] : undefined;
  const hasLoadedActiveContent = Boolean(
    loadedContentKey && Object.hasOwn(loadedContents, loadedContentKey),
  );
  const effectiveActiveFile =
    activeFile && hasLoadedActiveContent
      ? { ...activeFile, content: loadedActiveContent, truncated: false }
      : activeFile;
  const requiresLoadedContent = Boolean(
    activeFile &&
    !hasLoadedActiveContent &&
    (activeFile.truncated || (!activeFile.content && activeFile.raw_url)),
  );
  const canCopyActiveFile = Boolean(effectiveActiveFile) && !requiresLoadedContent;
  const activeCopyContent = effectiveActiveFile ? (effectiveActiveFile.content ?? '') : '';

  const templatePreview = useGistTemplatePreview({
    fileKey: loadedContentKey,
    filename: activeFile?.filename ?? '',
    language: activeFile?.language,
    content: activeCopyContent,
    isContentReady: canCopyActiveFile,
  });

  // 截断文件按需拉取到的 raw 内容回写 store，避免每次重开弹窗都重新请求。
  const handleContentLoaded = (filename: string, content: string, rawUrl?: string) => {
    if (!gist) return;
    const cacheKey = `${gist.id}:${filename}:${rawUrl ?? ''}`;
    setLoadedContents((previous) => ({ ...previous, [cacheKey]: content }));
    const state = useAppStore.getState();
    const latest =
      state.gists.find((item) => item.id === gist.id) ||
      state.starredGists.find((item) => item.id === gist.id) ||
      state.gistSearchResults.find((item) => item.id === gist.id) ||
      gist;

    const targetFile = latest.files?.[filename];
    if (!targetFile || (rawUrl && targetFile.raw_url && targetFile.raw_url !== rawUrl)) return;
    if (targetFile.content && !targetFile.truncated) return;
    updateGist({
      ...latest,
      files: {
        ...latest.files,
        [filename]: { ...targetFile, content, truncated: false },
      },
    });
  };

  useEffect(() => {
    const gistChanged = previousGistIdRef.current !== gist?.id;
    const updatedAtChanged =
      !gistChanged &&
      previousGistIdRef.current !== null &&
      previousGistUpdatedAtRef.current !== (gist?.updated_at ?? null);
    previousGistIdRef.current = gist?.id ?? null;
    previousGistUpdatedAtRef.current = gist?.updated_at ?? null;
    setActiveFilename((currentFilename) => {
      if (gistChanged) return files[0]?.filename || '';
      return currentFilename && files.some((file) => file.filename === currentFilename)
        ? currentFilename
        : files[0]?.filename || '';
    });
    if (gistChanged) {
      commitsAbortRef.current?.abort();
      commitsAbortRef.current = null;
      forceRefreshCommitsRef.current = false;
      setLoadedContents({});
      setActiveTab('files');
      setTagInput('');
      setCommits([]);
      setCommitsLoading(false);
      setCommitsError(null);
      setSelectedCommitSha(null);
      setRevisionSnapshots({});
      setDiffLoading(false);
      setDiffError(null);
      setHistoryFilename('');
    } else if (updatedAtChanged) {
      commitsAbortRef.current?.abort();
      commitsAbortRef.current = null;
      forceRefreshCommitsRef.current = true;
      setCommits([]);
      setCommitsLoading(false);
      setCommitsError(null);
      setSelectedCommitSha(null);
      setDiffLoading(false);
      setDiffError(null);
    }
  }, [gist?.id, gist?.updated_at, files]);

  const commitsAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      commitsAbortRef.current?.abort();
      commitsAbortRef.current = null;
    };
  }, []);

  const loadCommits = useCallback(
    async (forceRefresh = false) => {
      if (!gist) return;
      commitsAbortRef.current?.abort();
      const controller = new AbortController();
      commitsAbortRef.current = controller;
      setCommitsLoading(true);
      setCommitsError(null);
      try {
        const list = await fetchGistCommits(gist.id, 1, controller.signal, forceRefresh);
        if (controller.signal.aborted || commitsAbortRef.current !== controller) return;
        setCommits(list);
        setSelectedCommitSha((prev) =>
          !forceRefresh && prev && list.some((item) => item.version === prev)
            ? prev
            : (list[0]?.version ?? null),
        );
      } catch (error) {
        if (controller.signal.aborted) return;
        setCommitsError(resolveError(error, { fallback: t('gistHistory.load-commits-failed') }));
      } finally {
        if (commitsAbortRef.current === controller) {
          commitsAbortRef.current = null;
          setCommitsLoading(false);
        }
      }
    },
    [gist, fetchGistCommits, resolveError, t],
  );

  useEffect(() => {
    if (!isOpen || !gist || activeTab !== 'history') return;
    if (commits.length > 0 || commitsLoading || commitsError) return;
    const shouldForce = forceRefreshCommitsRef.current;
    forceRefreshCommitsRef.current = false;
    void loadCommits(shouldForce);
  }, [isOpen, gist, activeTab, commits.length, commitsLoading, commitsError, loadCommits]);

  const selectedCommitIndex = useMemo(
    () => (selectedCommitSha ? commits.findIndex((c) => c.version === selectedCommitSha) : -1),
    [commits, selectedCommitSha],
  );
  const parentCommitSha =
    selectedCommitIndex >= 0 && selectedCommitIndex + 1 < commits.length
      ? commits[selectedCommitIndex + 1].version
      : null;

  useEffect(() => {
    if (!isOpen || !gist || activeTab !== 'history' || !selectedCommitSha) return;
    const controller = new AbortController();
    let cancelled = false;

    const neededShas: string[] = [];
    if (!revisionSnapshots[selectedCommitSha]) neededShas.push(selectedCommitSha);
    if (parentCommitSha && !revisionSnapshots[parentCommitSha]) neededShas.push(parentCommitSha);
    if (neededShas.length === 0) {
      setDiffError(null);
      setDiffLoading(false);
      return;
    }

    setDiffLoading(true);
    setDiffError(null);
    Promise.all(neededShas.map((sha) => fetchGistRevision(gist.id, sha, controller.signal)))
      .then((results) => {
        if (cancelled) return;
        setRevisionSnapshots((prev) => {
          const next = { ...prev };
          results.forEach((snap, idx) => {
            next[neededShas[idx]] = snap;
          });
          return next;
        });
      })
      .catch((error) => {
        if (cancelled || controller.signal.aborted) return;
        setDiffError(resolveError(error, { fallback: t('gistHistory.load-revision-failed') }));
      })
      .finally(() => {
        if (!cancelled) setDiffLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    isOpen,
    gist,
    activeTab,
    selectedCommitSha,
    parentCommitSha,
    revisionSnapshots,
    fetchGistRevision,
    resolveError,
    t,
  ]);

  const selectedRevision = selectedCommitSha ? revisionSnapshots[selectedCommitSha] : undefined;
  const parentRevision = parentCommitSha ? revisionSnapshots[parentCommitSha] : undefined;

  const historyFilenames = useMemo(() => {
    const names = new Set<string>();
    if (selectedRevision) {
      Object.keys(selectedRevision.files || {}).forEach((name) => names.add(name));
    }
    if (parentRevision) {
      Object.keys(parentRevision.files || {}).forEach((name) => names.add(name));
    }
    return Array.from(names);
  }, [selectedRevision, parentRevision]);

  const effectiveHistoryFilename =
    historyFilename && historyFilenames.includes(historyFilename)
      ? historyFilename
      : (historyFilenames[0] ?? '');

  const diffComputation = useMemo(() => {
    if (!selectedRevision || !effectiveHistoryFilename) return null;
    const newContent = selectedRevision.files?.[effectiveHistoryFilename]?.content ?? '';
    const oldContent = parentRevision?.files?.[effectiveHistoryFilename]?.content ?? '';
    return computeLineDiff(oldContent, newContent);
  }, [selectedRevision, parentRevision, effectiveHistoryFilename]);

  const descriptionTags = useMemo(
    () => (gist ? extractDescriptionTags(gist.description) : []),
    [gist],
  );
  const customTagSet = useMemo(() => new Set(customTags), [customTags]);
  const mergedTags = useMemo(() => {
    const set = new Set<string>([...descriptionTags, ...customTags]);
    return Array.from(set);
  }, [descriptionTags, customTags]);

  const handleSubmitNewTag = () => {
    if (!gist || !onAddTag) return;
    const cleaned = tagInput.trim().replace(/^#+/, '');
    if (!cleaned) return;
    onAddTag(gist.id, cleaned);
    setTagInput('');
  };

  const handleCopy = async (text: string, message: string) => {
    const result = await safeWriteText(text);
    toast(
      result.success ? message : result.error || t('gistDetailModal.copy-failed'),
      result.success ? 'success' : 'error',
    );
  };

  const folderOptions = useMemo(() => flattenFolderTreeOptions(folders), [folders]);

  if (!gist) return null;
  const local = isLocalGist(gist);
  const canEditOrDelete = isMine || local;
  const updatedAtDate = parseValidDate(gist.updated_at);

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={getGistTitle(gist)}
      maxWidth="max-w-5xl"
      scrollable
      closeDisabled={isMutating}
    >
      <div className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-y-1 text-label-sm text-tertiary tabular-nums">
            <span>{gist.owner?.login || t('gistDetailModal.unknown-owner')}</span>
            {updatedAtDate && (
              <>
                <span className="mx-2">·</span>
                <span>
                  {t('gistDetailModal.updated')}{' '}
                  {formatDate(updatedAtDate, language, { dateStyle: 'medium', timeStyle: 'short' })}
                </span>
              </>
            )}
            <span className="mx-2">·</span>
            {local ? (
              <span className="inline-flex items-center gap-1 rounded-xs border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-px text-caption font-medium text-emerald-700 dark:text-emerald-400">
                <HardDrive className="size-3 shrink-0" aria-hidden="true" />
                {t('gistCard.local-only')}
              </span>
            ) : (
              <span>{gist.public ? t('gistDetailModal.public') : t('gistDetailModal.secret')}</span>
            )}
            {folderPath && (
              <>
                <span className="mx-2">·</span>
                <button
                  type="button"
                  onClick={() => {
                    if (folderId) {
                      onFolderClick?.(folderId);
                      onClose();
                    }
                  }}
                  className="inline-flex max-w-[260px] items-center gap-1 rounded-xs bg-fill-hover px-1.5 py-px text-caption text-secondary transition-colors hover:bg-accent-tint hover:text-accent-text"
                  title={folderPath}
                >
                  <Folder className="size-3 shrink-0" aria-hidden="true" />
                  <span className="truncate">{folderPath}</span>
                </button>
              </>
            )}
          </div>
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
            {onAnalyze &&
              (aiConfigStatus && !aiConfigStatus.isConfigured ? (
                <AISetupPopover reason={aiConfigStatus.reason} align="end">
                  <Button
                    type="button"
                    variant="outline"
                    className="gap-1.5 text-secondary hover:text-foreground"
                  >
                    <Bot className="size-3.5" aria-hidden="true" />
                    <span>{t('gistCard.ai-analyze')}</span>
                    <AISetupIndicatorDot />
                  </Button>
                </AISetupPopover>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  disabled={isAnalyzing}
                  onClick={() => void onAnalyze(gist)}
                  className="gap-1.5"
                >
                  {isAnalyzing ? (
                    <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Bot className="size-3.5" aria-hidden="true" />
                  )}
                  {t('gistCard.ai-analyze')}
                </Button>
              ))}
            {onMoveToFolder && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="outline" disabled={isMutating} className="gap-1.5">
                    <FolderInput className="size-3.5" aria-hidden="true" />
                    {t('gistFolders.move-to-folder')}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    onClick={() => void onMoveToFolder(gist.id, null)}
                    className={folderId === null ? 'bg-fill-selected font-medium' : undefined}
                  >
                    {t('gistFolders.uncategorized')}
                  </DropdownMenuItem>
                  {folderOptions.length > 0 && <DropdownMenuSeparator />}
                  {folderOptions.map((option) => (
                    <DropdownMenuItem
                      key={option.id}
                      onClick={() => void onMoveToFolder(gist.id, option.id)}
                      className={
                        folderId === option.id ? 'bg-fill-selected font-medium' : undefined
                      }
                    >
                      <span style={{ paddingLeft: `${option.depth * 12}px` }} className="truncate">
                        {option.name}
                      </span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {local && onPublishToGist && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={isMutating || !hasGitHubToken}
                    className="gap-1.5 border-accent-solid/30 text-accent-text hover:bg-accent-tint"
                  >
                    <UploadCloud className="size-3.5" aria-hidden="true" />
                    {t('gistCard.publish-to-gist')}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={() => void onPublishToGist(gist, false)}>
                    {t('gistCard.publish-as-secret')}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => void onPublishToGist(gist, true)}>
                    {t('gistCard.publish-as-public')}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {canEditOrDelete && onEdit && (
              <Button
                type="button"
                variant="outline"
                disabled={isMutating}
                onClick={() => onEdit(gist)}
                className="gap-1.5"
              >
                <PenLine className="size-3.5" aria-hidden="true" />
                {t('gistCard.edit')}
              </Button>
            )}
            {!local && gist.starred && onUnstar && (
              <Button
                type="button"
                variant="outline"
                disabled={isMutating}
                onClick={() => void onUnstar(gist)}
                className="gap-1.5 text-warning"
              >
                <StarOff className="size-3.5" aria-hidden="true" />
                {t('gistCard.unstar')}
              </Button>
            )}
            {canEditOrDelete && onDelete && (
              <Button
                type="button"
                variant="outline"
                disabled={isMutating}
                onClick={() => void onDelete(gist)}
                className="gap-1.5 text-destructive hover:bg-destructive-tint hover:text-destructive"
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                {t('gistCard.delete')}
              </Button>
            )}
            {!local && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => handleCopy(gist.html_url, t('gistDetailModal.link-copied'))}
                  className="gap-1.5"
                >
                  <Copy className="size-3.5" />
                  {t('gistDetailModal.copy-link')}
                </Button>
                <Button asChild variant="outline" className="gap-1.5">
                  <a href={gist.html_url} target="_blank" rel="noopener noreferrer">
                    <ExternalLink className="size-3.5" aria-hidden="true" />
                    {t('gistDetailModal.open')}
                  </a>
                </Button>
              </>
            )}
          </div>
        </div>

        {gist.ai_summary && (
          <div className="rounded-md border border-subtle bg-accent-tint/50 px-3.5 py-2.5 text-label text-foreground">
            {gist.ai_summary}
          </div>
        )}

        {(mergedTags.length > 0 || onAddTag) && (
          <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-subtle bg-sunken/50 px-3 py-2">
            <Tag className="size-3.5 shrink-0 text-tertiary" aria-hidden="true" />
            {mergedTags.map((tag) => {
              const isCustom = customTagSet.has(tag);
              return (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1 rounded-xs bg-fill-hover px-2 py-0.5 text-caption font-medium text-secondary"
                >
                  <button
                    type="button"
                    onClick={() => {
                      onTagClick?.(tag);
                      onClose();
                    }}
                    className="rounded-xs hover:text-accent-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    #{tag}
                  </button>
                  {isCustom && onRemoveTag && (
                    <button
                      type="button"
                      onClick={() => onRemoveTag(gist.id, tag)}
                      aria-label={t('gistTags.remove-tag', { tag })}
                      className="rounded-xs text-tertiary hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <X className="size-3" aria-hidden="true" />
                    </button>
                  )}
                </span>
              );
            })}
            {onAddTag && (
              <div className="ml-auto flex items-center gap-1.5">
                <Input
                  value={tagInput}
                  onChange={(event) => setTagInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      handleSubmitNewTag();
                    }
                  }}
                  placeholder={t('gistTags.add-tag-placeholder')}
                  aria-label={t('gistTags.add-tag-placeholder')}
                  className="h-7 w-36 text-caption"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!tagInput.trim().replace(/^#+/, '')}
                  onClick={handleSubmitNewTag}
                  className="h-7 gap-1 px-2 text-caption"
                >
                  <Plus className="size-3" aria-hidden="true" />
                  {t('gistTags.add')}
                </Button>
              </div>
            )}
          </div>
        )}

        <div className="flex items-center gap-1 border-b border-subtle pb-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-pressed={activeTab === 'files'}
            onClick={() => setActiveTab('files')}
            className={`gap-1.5 ${
              activeTab === 'files'
                ? 'bg-fill-selected text-foreground shadow-elev-0'
                : 'text-secondary hover:text-foreground'
            }`}
          >
            <FileCode2 className="size-3.5" aria-hidden="true" />
            {t('gistHistory.tab-files')}
          </Button>
          {!local && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-pressed={activeTab === 'history'}
              onClick={() => setActiveTab('history')}
              className={`gap-1.5 ${
                activeTab === 'history'
                  ? 'bg-fill-selected text-foreground shadow-elev-0'
                  : 'text-secondary hover:text-foreground'
              }`}
            >
              <History className="size-3.5" aria-hidden="true" />
              {t('gistHistory.tab-history')}
              {commits.length > 0 && (
                <span className="rounded-xs bg-fill-hover px-1.5 text-caption tabular-nums">
                  {commits.length}
                </span>
              )}
            </Button>
          )}
        </div>

        {activeTab === 'files' ? (
          <>
            <div className="flex flex-wrap gap-1.5">
              {files.map((file) => {
                const isSelected = activeFile?.filename === file.filename;
                return (
                  <Button
                    key={file.filename}
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-pressed={isSelected}
                    onClick={() => setActiveFilename(file.filename)}
                    className={`h-auto! min-h-control-sm min-w-0 max-w-full whitespace-normal break-all px-2.5 py-1 text-left ${
                      isSelected
                        ? 'bg-fill-selected text-foreground shadow-elev-0'
                        : 'bg-fill-hover/60 text-secondary hover:bg-fill-hover hover:text-foreground'
                    }`}
                  >
                    {file.filename}
                  </Button>
                );
              })}
            </div>

            {activeFile ? (
              <div className="min-w-0 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="truncate text-label font-medium text-foreground">
                      {activeFile.filename}
                    </div>
                    <div className="text-label-sm text-tertiary tabular-nums">
                      {activeFile.language || inferGistCodeLanguage(activeFile.filename)} ·{' '}
                      {formatNumber(activeFile.size, language)} bytes
                      {activeFile.truncated ? ` · ${t('gistDetailModal.content-truncated')}` : ''}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {(templatePreview.hasVariables || templatePreview.previewKind) && (
                      <div
                        role="group"
                        aria-label={t('gistPreview.view-mode-label')}
                        className="inline-flex items-center rounded-md border border-subtle bg-sunken p-0.5"
                      >
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-pressed={templatePreview.viewMode === 'source'}
                          onClick={() => templatePreview.setViewMode('source')}
                          className={`h-7 px-2.5 text-caption ${
                            templatePreview.viewMode === 'source'
                              ? 'bg-elevated font-medium text-foreground shadow-elev-0'
                              : 'text-secondary hover:text-foreground'
                          }`}
                        >
                          {templatePreview.hasVariables
                            ? t('gistPreview.mode-raw-source')
                            : t('gistPreview.mode-source')}
                        </Button>
                        {templatePreview.hasVariables && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            aria-pressed={templatePreview.viewMode === 'filled'}
                            onClick={() => templatePreview.setViewMode('filled')}
                            className={`h-7 px-2.5 text-caption ${
                              templatePreview.viewMode === 'filled'
                                ? 'bg-elevated font-medium text-foreground shadow-elev-0'
                                : 'text-secondary hover:text-foreground'
                            }`}
                          >
                            {t('gistPreview.mode-filled')}
                          </Button>
                        )}
                        {templatePreview.previewKind && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            aria-pressed={templatePreview.viewMode === 'preview'}
                            onClick={() => templatePreview.setViewMode('preview')}
                            className={`h-7 px-2.5 text-caption ${
                              templatePreview.viewMode === 'preview'
                                ? 'bg-elevated font-medium text-foreground shadow-elev-0'
                                : 'text-secondary hover:text-foreground'
                            }`}
                          >
                            {t('gistPreview.mode-preview')}
                          </Button>
                        )}
                      </div>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!canCopyActiveFile}
                      onClick={() =>
                        handleCopy(activeCopyContent, t('gistDetailModal.file-copied'))
                      }
                      className="gap-1.5"
                    >
                      <Copy className="size-3.5" />
                      {t('gistDetailModal.copy-file')}
                    </Button>
                    {templatePreview.hasVariables && (
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        disabled={!canCopyActiveFile}
                        onClick={() =>
                          handleCopy(
                            templatePreview.renderedContent,
                            t('gistTemplate.filled-copied'),
                          )
                        }
                        className="gap-1.5"
                      >
                        <ClipboardCheck className="size-3.5" aria-hidden="true" />
                        {t('gistTemplate.copy-filled')}
                      </Button>
                    )}
                  </div>
                </div>

                {templatePreview.hasVariables && (
                  <div className="rounded-md border border-subtle bg-sunken/70 px-3.5 py-3">
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={templatePreview.toggleVariableBar}
                        aria-expanded={templatePreview.isVariableBarExpanded}
                        className="inline-flex items-center gap-1.5 rounded-xs text-label-sm font-medium text-foreground transition-colors hover:text-accent-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {templatePreview.isVariableBarExpanded ? (
                          <ChevronDown className="size-4" aria-hidden="true" />
                        ) : (
                          <ChevronRight className="size-4" aria-hidden="true" />
                        )}
                        <span>
                          {t('gistTemplate.variables-heading', {
                            count: templatePreview.variables.length,
                          })}
                        </span>
                      </button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={!templatePreview.hasModifiedVariables}
                        onClick={() => {
                          templatePreview.resetVariables();
                          toast(t('gistTemplate.defaults-restored'), 'info');
                        }}
                        className="h-7 gap-1 px-2 text-caption text-accent-text hover:text-accent-text disabled:text-tertiary"
                      >
                        <RotateCcw className="size-3" aria-hidden="true" />
                        <span>{t('gistTemplate.reset-defaults')}</span>
                      </Button>
                    </div>

                    {templatePreview.isVariableBarExpanded && (
                      <div className="mt-3 grid grid-cols-2 gap-3">
                        {templatePreview.variables.map((variable) => {
                          const isMultiline =
                            Object.hasOwn(templatePreview.multilineFields, variable.name) &&
                            templatePreview.multilineFields[variable.name];
                          const currentValue = templatePreview.values[variable.name] ?? '';
                          const fieldId = `gist-tpl-var-${variable.name}`;
                          return (
                            <div
                              key={variable.name}
                              className={`flex min-w-0 flex-col gap-1.5 rounded-md border border-default bg-elevated p-2.5 transition-colors focus-within:border-accent-solid focus-within:ring-1 focus-within:ring-accent-solid ${
                                isMultiline ? 'col-span-2' : ''
                              }`}
                            >
                              <div className="flex min-w-0 items-center justify-between gap-2">
                                <label
                                  htmlFor={fieldId}
                                  title={variable.name}
                                  className="min-w-0 flex-1 truncate font-mono text-caption font-medium text-secondary"
                                >
                                  {variable.name}
                                </label>
                                <button
                                  type="button"
                                  aria-pressed={isMultiline}
                                  aria-label={t('gistTemplate.toggle-multiline', {
                                    name: variable.name,
                                  })}
                                  title={t('gistTemplate.toggle-multiline', {
                                    name: variable.name,
                                  })}
                                  onClick={() => templatePreview.toggleMultiline(variable.name)}
                                  className={`shrink-0 rounded-xs p-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                                    isMultiline
                                      ? 'bg-accent-tint text-accent-text'
                                      : 'text-tertiary hover:bg-fill-hover hover:text-foreground'
                                  }`}
                                >
                                  <AlignLeft className="size-3.5" aria-hidden="true" />
                                </button>
                              </div>
                              {isMultiline ? (
                                <Textarea
                                  id={fieldId}
                                  rows={3}
                                  value={currentValue}
                                  placeholder={
                                    variable.defaultValue ||
                                    t('gistTemplate.input-placeholder', { name: variable.name })
                                  }
                                  onChange={(event) =>
                                    templatePreview.setVariableValue(
                                      variable.name,
                                      event.target.value,
                                    )
                                  }
                                  className="min-h-0 min-w-0 resize-y rounded-sm px-2.5 py-1.5 font-mono text-caption"
                                />
                              ) : (
                                <Input
                                  id={fieldId}
                                  type="text"
                                  value={currentValue}
                                  placeholder={
                                    variable.defaultValue ||
                                    t('gistTemplate.input-placeholder', { name: variable.name })
                                  }
                                  onChange={(event) =>
                                    templatePreview.setVariableValue(
                                      variable.name,
                                      event.target.value,
                                    )
                                  }
                                  className="h-auto min-w-0 rounded-sm px-2.5 py-1.5 font-mono text-caption"
                                />
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {templatePreview.viewMode === 'preview' &&
                templatePreview.previewKind &&
                canCopyActiveFile ? (
                  templatePreview.previewKind === 'markdown' ? (
                    <ScrollableRegion
                      aria-label={t('gistDetailModal.markdown-preview-region')}
                      className="max-h-[60vh] overflow-auto rounded-md border border-subtle bg-elevated p-6"
                    >
                      <MarkdownRenderer content={templatePreview.renderedContent} />
                    </ScrollableRegion>
                  ) : templatePreview.previewKind === 'mermaid' ? (
                    <ScrollableRegion
                      aria-label={t('gistDetailModal.mermaid-preview-region')}
                      className="max-h-[60vh] overflow-auto rounded-md border border-subtle bg-elevated p-6"
                    >
                      <MermaidBlock code={templatePreview.renderedContent} />
                    </ScrollableRegion>
                  ) : (
                    <SandboxedSvgPreview
                      svgContent={templatePreview.renderedContent}
                      filename={activeFile.filename}
                    />
                  )
                ) : (
                  <HighlightedCode
                    key={`${gist.id}:${activeFile.filename}:${activeFile.raw_url ?? ''}`}
                    file={effectiveActiveFile!}
                    displayContent={
                      templatePreview.hasVariables && templatePreview.viewMode === 'filled'
                        ? templatePreview.renderedContent
                        : undefined
                    }
                    fetchRaw={fetchGistFileRaw}
                    onContentLoaded={handleContentLoaded}
                  />
                )}
              </div>
            ) : (
              <div className="rounded-md bg-sunken py-10 text-center text-label text-tertiary">
                {t('gistDetailModal.no-files')}
              </div>
            )}
          </>
        ) : (
          <div className="min-w-0">
            {commitsLoading ? (
              <div className="rounded-md border border-subtle bg-sunken px-6 py-4">
                <DocumentSkeleton label={t('gistHistory.loading-commits')} />
              </div>
            ) : commitsError ? (
              <div className="flex flex-col items-center justify-center rounded-md border border-subtle bg-sunken p-8">
                <CircleAlert className="mb-3 size-8 stroke-[1.5] text-tertiary" />
                <p className="mb-4 max-w-md text-center text-label text-secondary">
                  {commitsError}
                </p>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => void loadCommits(true)}
                  className="gap-1.5"
                >
                  <RefreshCw className="size-3.5" />
                  {t('gistDetailModal.retry')}
                </Button>
              </div>
            ) : commits.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-3 rounded-md border border-subtle bg-sunken py-10 text-center text-label text-tertiary">
                <span>{t('gistHistory.no-commits')}</span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={commitsLoading}
                  onClick={() => void loadCommits(true)}
                  className="h-7 gap-1.5 px-2.5 text-caption"
                >
                  <RefreshCw className="size-3" aria-hidden="true" />
                  {t('gistHistory.refresh-history')}
                </Button>
              </div>
            ) : (
              <div className="flex flex-col gap-4 lg:flex-row">
                <div className="w-full shrink-0 space-y-1.5 lg:max-h-[58vh] lg:w-64 lg:overflow-y-auto lg:pr-1">
                  <div className="flex items-center justify-between gap-2 pb-1">
                    <span className="text-caption font-medium text-tertiary">
                      {t('gistHistory.tab-history')}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={commitsLoading}
                      onClick={() => void loadCommits(true)}
                      aria-label={t('gistHistory.refresh-history')}
                      title={t('gistHistory.refresh-history')}
                      className="h-6 gap-1 px-2 text-caption text-secondary hover:text-foreground"
                    >
                      <RefreshCw
                        className={`size-3 ${commitsLoading ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      <span>{t('gistHistory.refresh-history')}</span>
                    </Button>
                  </div>
                  {commits.map((commit, index) => {
                    const isSelected = commit.version === selectedCommitSha;
                    const commitDate = parseValidDate(commit.committed_at);
                    return (
                      <button
                        key={commit.version}
                        type="button"
                        onClick={() => setSelectedCommitSha(commit.version)}
                        className={`w-full rounded-md border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                          isSelected
                            ? 'border-accent-solid/50 bg-accent-tint/40 text-foreground'
                            : 'border-subtle bg-sunken/40 text-secondary hover:bg-fill-hover'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-caption font-semibold text-foreground">
                            {commit.version.slice(0, 7)}
                          </span>
                          <span className="text-caption tabular-nums">
                            <span className="text-success">
                              +{commit.change_status?.additions ?? 0}
                            </span>{' '}
                            <span className="text-destructive">
                              -{commit.change_status?.deletions ?? 0}
                            </span>
                          </span>
                        </div>
                        <div className="mt-1 truncate text-caption text-tertiary">
                          {commit.user?.login || t('gistDetailModal.unknown-owner')}
                          {index === commits.length - 1
                            ? ` · ${t('gistHistory.initial-revision')}`
                            : ''}
                        </div>
                        {commitDate && (
                          <div className="mt-0.5 text-caption text-tertiary tabular-nums">
                            {formatDate(commitDate, language, {
                              dateStyle: 'medium',
                              timeStyle: 'short',
                            })}
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>

                <div className="min-w-0 flex-1 space-y-3">
                  {diffLoading ? (
                    <div className="rounded-md border border-subtle bg-sunken px-6 py-4">
                      <DocumentSkeleton label={t('gistHistory.loading-diff')} />
                    </div>
                  ) : diffError ? (
                    <div className="flex flex-col items-center justify-center rounded-md border border-subtle bg-sunken p-8">
                      <CircleAlert className="mb-3 size-8 stroke-[1.5] text-tertiary" />
                      <p className="mb-4 max-w-md text-center text-label text-secondary">
                        {diffError}
                      </p>
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() => {
                          setDiffError(null);
                          setRevisionSnapshots((prev) => {
                            const next = { ...prev };
                            if (selectedCommitSha) delete next[selectedCommitSha];
                            if (parentCommitSha) delete next[parentCommitSha];
                            return next;
                          });
                        }}
                        className="gap-1.5"
                      >
                        <RefreshCw className="size-3.5" />
                        {t('gistDetailModal.retry')}
                      </Button>
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap gap-1.5">
                          {historyFilenames.map((name) => (
                            <Button
                              key={name}
                              type="button"
                              variant="ghost"
                              size="sm"
                              aria-pressed={effectiveHistoryFilename === name}
                              onClick={() => setHistoryFilename(name)}
                              className={`h-7 px-2 text-caption ${
                                effectiveHistoryFilename === name
                                  ? 'bg-fill-selected text-foreground shadow-elev-0'
                                  : 'bg-fill-hover/60 text-secondary hover:bg-fill-hover'
                              }`}
                            >
                              {name}
                            </Button>
                          ))}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <div className="inline-flex rounded-md border border-subtle bg-sunken p-0.5">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              aria-pressed={diffMode === 'split'}
                              onClick={() => setDiffMode('split')}
                              className={`h-6 gap-1 px-2 text-caption ${
                                diffMode === 'split'
                                  ? 'bg-raised text-foreground shadow-elev-0'
                                  : 'text-tertiary'
                              }`}
                            >
                              <Columns2 className="size-3" aria-hidden="true" />
                              {t('gistHistory.diff-split')}
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              aria-pressed={diffMode === 'unified'}
                              onClick={() => setDiffMode('unified')}
                              className={`h-6 gap-1 px-2 text-caption ${
                                diffMode === 'unified'
                                  ? 'bg-raised text-foreground shadow-elev-0'
                                  : 'text-tertiary'
                              }`}
                            >
                              <Rows3 className="size-3" aria-hidden="true" />
                              {t('gistHistory.diff-unified')}
                            </Button>
                          </div>
                          {selectedRevision?.files?.[effectiveHistoryFilename] && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                handleCopy(
                                  selectedRevision.files[effectiveHistoryFilename]?.content ?? '',
                                  t('gistHistory.revision-copied'),
                                )
                              }
                              className="h-7 gap-1 px-2 text-caption"
                            >
                              <Copy className="size-3" aria-hidden="true" />
                              {t('gistHistory.copy-revision')}
                            </Button>
                          )}
                        </div>
                      </div>

                      {diffComputation?.truncated ? (
                        <div className="rounded-md border border-subtle bg-sunken p-6 text-center text-label-sm text-secondary">
                          {t('gistHistory.diff-truncated')}
                        </div>
                      ) : diffComputation && diffMode === 'unified' ? (
                        <Table
                          regionLabel={t('gistHistory.unified-diff-region')}
                          containerClassName="max-h-[52vh] overflow-auto rounded-md border border-subtle bg-sunken font-mono text-caption leading-5"
                          className="w-full table-fixed border-collapse text-caption"
                        >
                          <TableCaption srOnly>
                            {t('gistHistory.unified-diff-caption')}
                          </TableCaption>
                          <TableHeader className="sr-only">
                            <TableRow className="border-0 hover:bg-transparent">
                              <TableHead scope="col">{t('gistHistory.col-old-line')}</TableHead>
                              <TableHead scope="col">{t('gistHistory.col-new-line')}</TableHead>
                              <TableHead scope="col">{t('gistHistory.col-change')}</TableHead>
                              <TableHead scope="col">{t('gistHistory.col-code')}</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {diffComputation.unified.map((line, idx) => (
                              <TableRow
                                key={idx}
                                className={
                                  line.type === 'added'
                                    ? 'border-0 bg-success-tint/50 hover:bg-success-tint/50'
                                    : line.type === 'removed'
                                      ? 'border-0 bg-destructive-tint/50 hover:bg-destructive-tint/50'
                                      : 'border-0 hover:bg-transparent'
                                }
                              >
                                <TableCell className="w-10 select-none border-r border-subtle px-2 py-0 text-right text-tertiary tabular-nums">
                                  {line.oldLineNumber ?? ''}
                                </TableCell>
                                <TableCell className="w-10 select-none border-r border-subtle px-2 py-0 text-right text-tertiary tabular-nums">
                                  {line.newLineNumber ?? ''}
                                </TableCell>
                                <TableCell className="w-5 select-none px-1 py-0 text-center text-tertiary">
                                  {line.type === 'added'
                                    ? '+'
                                    : line.type === 'removed'
                                      ? '-'
                                      : ' '}
                                </TableCell>
                                <TableCell className="whitespace-pre-wrap wrap-anywhere px-2 py-0 text-foreground">
                                  {line.content}
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      ) : diffComputation ? (
                        <Table
                          regionLabel={t('gistHistory.split-diff-region')}
                          containerClassName="max-h-[52vh] overflow-auto rounded-md border border-subtle bg-sunken font-mono text-caption leading-5"
                          className="w-full table-fixed border-collapse text-caption"
                        >
                          <TableCaption srOnly>{t('gistHistory.split-diff-caption')}</TableCaption>
                          <TableHeader className="sr-only">
                            <TableRow className="border-0 hover:bg-transparent">
                              <TableHead scope="col">{t('gistHistory.col-left-line')}</TableHead>
                              <TableHead scope="col">{t('gistHistory.col-left-content')}</TableHead>
                              <TableHead scope="col">{t('gistHistory.col-right-line')}</TableHead>
                              <TableHead scope="col">
                                {t('gistHistory.col-right-content')}
                              </TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {diffComputation.split.map((row, idx) => (
                              <TableRow key={idx} className="border-0 hover:bg-transparent">
                                <TableCell
                                  className={`w-10 select-none border-r border-subtle px-1.5 py-0 text-right text-tertiary tabular-nums ${
                                    row.left.type === 'removed' ? 'bg-destructive-tint/50' : ''
                                  }`}
                                >
                                  {row.left.lineNumber ?? ''}
                                </TableCell>
                                <TableCell
                                  className={`w-1/2 whitespace-pre-wrap wrap-anywhere border-r border-subtle px-2 py-0 text-foreground ${
                                    row.left.type === 'removed' ? 'bg-destructive-tint/40' : ''
                                  }`}
                                >
                                  {row.left.content}
                                </TableCell>
                                <TableCell
                                  className={`w-10 select-none border-r border-subtle px-1.5 py-0 text-right text-tertiary tabular-nums ${
                                    row.right.type === 'added' ? 'bg-success-tint/50' : ''
                                  }`}
                                >
                                  {row.right.lineNumber ?? ''}
                                </TableCell>
                                <TableCell
                                  className={`w-1/2 whitespace-pre-wrap wrap-anywhere px-2 py-0 text-foreground ${
                                    row.right.type === 'added' ? 'bg-success-tint/40' : ''
                                  }`}
                                >
                                  {row.right.content}
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      ) : (
                        <div className="rounded-md bg-sunken py-10 text-center text-label text-tertiary">
                          {t('gistDetailModal.no-files')}
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
};

import { formatDate, parseValidDate } from '../i18n/format';
import { useT } from '../i18n/useT';
import React, { useMemo, useState } from 'react';
import {
  Bot,
  ClipboardCopy,
  Clock,
  Copy,
  PenLine,
  ExternalLink,
  FileCode2,
  Folder,
  FolderInput,
  HardDrive,
  LoaderCircle,
  Square,
  SquareCheckBig,
  StarOff,
  Trash2,
  UploadCloud,
  User,
} from 'lucide-react';
import type { Gist, GistFolder } from '../types';
import { useAppStore } from '../store/useAppStore';
import { useDialog } from '../hooks/useDialog';
import { safeWriteText } from '../utils/clipboardUtils';
import {
  getGistFileCount,
  getGistPrimaryLanguage,
  getGistTitle,
  isLocalGist,
} from '../utils/gistUtils';
import { flattenFolderTreeOptions } from '../utils/gistFolderUtils';
import { Button } from './ui/button';
import { CardPrimaryTrigger } from './ui/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { AISetupIndicatorDot, AISetupPopover } from './AISetupPopover';
import type { AIConfigStatus } from '../utils/configGuards';

interface GistCardProps {
  gist: Gist;
  isMine: boolean;
  isAnalyzing?: boolean;
  isMutating?: boolean;
  selectionMode?: boolean;
  isSelected?: boolean;
  onToggleSelect?: (gistId: string, shiftKey: boolean) => void;
  tags?: string[];
  onTagClick?: (tag: string) => void;
  onOpen: (gist: Gist) => void;
  onEdit: (gist: Gist) => void;
  onDeleted?: (gistId: string) => void;
  onUnstarred: (gistId: string) => void;
  onAnalyze?: (gist: Gist) => void | Promise<void>;
  aiConfigStatus?: AIConfigStatus;
  onCopyContent?: (gist: Gist) => void | Promise<unknown>;
  onUnstar?: (gist: Gist, onUnstarred?: (gistId: string) => void) => void | Promise<void>;
  onDelete?: (gist: Gist, onDeleted?: (gistId: string) => void) => void | Promise<void>;
  folderId?: string | null;
  folderPath?: string | null;
  folders?: GistFolder[];
  onFolderClick?: (folderId: string) => void;
  onMoveToFolder?: (gistId: string, folderId: string | null) => void | Promise<void>;
  onPublishToGist?: (gist: Gist, isPublic: boolean) => void | Promise<void>;
  hasGitHubToken?: boolean;
}

const EMPTY_TAGS: string[] = [];
const EMPTY_FOLDERS: GistFolder[] = [];

const GistCardComponent: React.FC<GistCardProps> = ({
  gist,
  isMine,
  isAnalyzing = false,
  isMutating = false,
  selectionMode = false,
  isSelected = false,
  onToggleSelect,
  tags = EMPTY_TAGS,
  onTagClick,
  onOpen,
  onEdit,
  onDeleted,
  onUnstarred,
  onAnalyze,
  aiConfigStatus,
  onCopyContent,
  onUnstar,
  onDelete,
  folderId = null,
  folderPath = null,
  folders = EMPTY_FOLDERS,
  onFolderClick,
  onMoveToFolder,
  onPublishToGist,
  hasGitHubToken = true,
}) => {
  const { toast } = useDialog();
  const language = useAppStore((state) => state.language);
  const t = useT('gists');
  const [isCopyingContent, setIsCopyingContent] = useState(false);
  const local = isLocalGist(gist);
  const canEditOrDelete = isMine || local;
  const title = getGistTitle(gist);
  const primaryLanguage = getGistPrimaryLanguage(gist);
  const fileCount = getGistFileCount(gist);
  const updatedDate = parseValidDate(gist.updated_at);
  const folderOptions = useMemo(() => flattenFolderTreeOptions(folders), [folders]);

  const fileNames = useMemo(
    () =>
      Object.values(gist.files || {})
        .slice(0, 3)
        .map((file) => file.filename)
        .join(', '),
    [gist.files],
  );

  const bodyText = useMemo(() => {
    const trimmedSummary = gist.ai_summary?.trim();
    if (trimmedSummary) return trimmedSummary;

    const trimmedDescription = gist.description?.trim();
    if (trimmedDescription && trimmedDescription !== title) return trimmedDescription;

    if (fileNames && fileNames !== title) return fileNames;

    if (!trimmedDescription && !fileNames) return t('gistCard.no-description');

    return null;
  }, [gist.ai_summary, gist.description, title, fileNames, t]);

  const handleCopyLink = async (event: React.MouseEvent) => {
    event.stopPropagation();
    const result = await safeWriteText(gist.html_url);
    toast(
      result.success ? t('gistCard.link-copied') : result.error || t('gistCard.copy-failed'),
      result.success ? 'success' : 'error',
    );
  };

  const handleCopyContent = async (event: React.MouseEvent) => {
    event.stopPropagation();
    if (!onCopyContent || isCopyingContent) return;
    setIsCopyingContent(true);
    try {
      await onCopyContent(gist);
    } finally {
      setIsCopyingContent(false);
    }
  };

  const handleAnalyze = (event: React.MouseEvent) => {
    event.stopPropagation();
    void onAnalyze?.(gist);
  };

  const handleUnstar = (event: React.MouseEvent) => {
    event.stopPropagation();
    void onUnstar?.(gist, onUnstarred);
  };

  const handleDelete = (event: React.MouseEvent) => {
    event.stopPropagation();
    void onDelete?.(gist, onDeleted);
  };

  const handleDragStart = (event: React.DragEvent<HTMLElement>) => {
    if (selectionMode) return;
    event.dataTransfer.setData('application/x-gsm-gist-id', gist.id);
    event.dataTransfer.setData('text/plain', gist.id);
    event.dataTransfer.effectAllowed = 'move';
  };

  return (
    <article
      draggable={!selectionMode}
      onDragStart={handleDragStart}
      className={`app-list-row ui-card group relative ${
        selectionMode && isSelected ? 'border-accent-solid/50 bg-accent-tint/20' : ''
      }`}
    >
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          {selectionMode && (
            <button
              type="button"
              role="checkbox"
              aria-checked={isSelected}
              aria-label={t('gistBulk.select-item', { title })}
              onClick={(event) => {
                event.stopPropagation();
                onToggleSelect?.(gist.id, event.shiftKey);
              }}
              className="relative z-10 mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-sm text-secondary transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {isSelected ? (
                <SquareCheckBig className="size-4 text-accent-text" aria-hidden="true" />
              ) : (
                <Square className="size-4 text-tertiary" aria-hidden="true" />
              )}
            </button>
          )}
          <div className="min-w-0 flex-1">
            <h2 className="app-list-row-title min-w-0">
              <CardPrimaryTrigger
                onClick={(event) => {
                  if (selectionMode && onToggleSelect) {
                    onToggleSelect(gist.id, event.shiftKey);
                    return;
                  }
                  onOpen(gist);
                }}
                className="block w-full truncate"
              >
                {title}
              </CardPrimaryTrigger>
            </h2>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-label-sm text-tertiary tabular-nums">
              <span className="inline-flex items-center gap-1.5">
                <User className="size-3.5 shrink-0" />
                {gist.owner?.login || t('gistCard.unknown')}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Clock className="size-3.5 shrink-0" />
                {updatedDate ? formatDate(updatedDate, language) : ''}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <FileCode2 className="size-3.5 shrink-0" />
                {t('gistCard.file-count', { count: fileCount })}
              </span>
              {primaryLanguage && (
                <span className="rounded-xs bg-fill-hover px-1.5 py-px text-caption font-medium text-secondary">
                  {primaryLanguage}
                </span>
              )}
              {local ? (
                <span className="inline-flex items-center gap-1 rounded-xs border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-px text-caption font-medium text-emerald-700 dark:text-emerald-400">
                  <HardDrive className="size-3 shrink-0" aria-hidden="true" />
                  {t('gistCard.local-only')}
                </span>
              ) : (
                <span className="rounded-xs bg-fill-hover px-1.5 py-px text-caption text-tertiary">
                  {gist.public ? t('gistCard.public') : t('gistCard.secret')}
                </span>
              )}
              {folderPath && (
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    if (folderId) onFolderClick?.(folderId);
                  }}
                  className="relative z-10 inline-flex max-w-[240px] items-center gap-1 rounded-xs bg-fill-hover px-1.5 py-px text-caption text-secondary transition-colors hover:bg-accent-tint hover:text-accent-text"
                  title={folderPath}
                >
                  <Folder className="size-3 shrink-0" aria-hidden="true" />
                  <span className="truncate">{folderPath}</span>
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="app-row-actions relative z-10 flex shrink-0 items-center">
          {aiConfigStatus && !aiConfigStatus.isConfigured ? (
            <AISetupPopover reason={aiConfigStatus.reason} stopPropagation>
              <Button
                type="button"
                variant="ghost"
                onClick={(event) => event.stopPropagation()}
                className="app-row-action relative"
                title={t('gistCard.ai-analyze')}
                aria-label={t('gistCard.ai-analyze')}
              >
                <Bot className="size-3.5" />
                <AISetupIndicatorDot className="absolute right-1 top-1" />
              </Button>
            </AISetupPopover>
          ) : (
            <Button
              type="button"
              variant="ghost"
              onClick={handleAnalyze}
              disabled={isAnalyzing}
              className="app-row-action"
              title={t('gistCard.ai-analyze')}
              aria-label={t('gistCard.ai-analyze')}
            >
              {isAnalyzing ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : (
                <Bot className="size-3.5" />
              )}
            </Button>
          )}
          {onCopyContent && fileCount > 0 && (
            <Button
              type="button"
              variant="ghost"
              onClick={handleCopyContent}
              disabled={isCopyingContent}
              className="app-row-action"
              title={t('gistCard.copy-content')}
              aria-label={t('gistCard.copy-content')}
            >
              {isCopyingContent ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : (
                <ClipboardCopy className="size-3.5" />
              )}
            </Button>
          )}
          {onMoveToFolder && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={(event) => event.stopPropagation()}
                  disabled={isMutating}
                  className="app-row-action"
                  title={t('gistFolders.move-to-folder')}
                  aria-label={t('gistFolders.move-to-folder')}
                >
                  <FolderInput className="size-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" onClick={(event) => event.stopPropagation()}>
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
                    className={folderId === option.id ? 'bg-fill-selected font-medium' : undefined}
                  >
                    <span style={{ paddingLeft: `${option.depth * 12}px` }} className="truncate">
                      {option.name}
                    </span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {local ? (
            onPublishToGist && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={(event) => event.stopPropagation()}
                    disabled={isMutating || !hasGitHubToken}
                    className="app-row-action text-accent-text"
                    title={t('gistCard.publish-to-gist')}
                    aria-label={t('gistCard.publish-to-gist')}
                  >
                    <UploadCloud className="size-3.5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" onClick={(event) => event.stopPropagation()}>
                  <DropdownMenuItem onClick={() => void onPublishToGist(gist, false)}>
                    {t('gistCard.publish-as-secret')}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => void onPublishToGist(gist, true)}>
                    {t('gistCard.publish-as-public')}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )
          ) : (
            <>
              <Button
                type="button"
                variant="ghost"
                onClick={handleCopyLink}
                className="app-row-action"
                title={t('gistCard.copy-link')}
                aria-label={t('gistCard.copy-link')}
              >
                <Copy className="size-3.5" />
              </Button>
              <a
                href={gist.html_url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(event) => event.stopPropagation()}
                className="app-row-action"
                title={t('gistCard.open-link')}
                aria-label={t('gistCard.open-link')}
              >
                <ExternalLink className="size-3.5" />
              </a>
              {gist.starred && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={handleUnstar}
                  disabled={isMutating}
                  className="app-row-action text-warning"
                  title={t('gistCard.unstar')}
                  aria-label={t('gistCard.unstar')}
                >
                  <StarOff className="size-3.5" />
                </Button>
              )}
            </>
          )}
          {canEditOrDelete && (
            <>
              <Button
                type="button"
                variant="ghost"
                onClick={(event) => {
                  event.stopPropagation();
                  onEdit(gist);
                }}
                className="app-row-action"
                title={t('gistCard.edit')}
                aria-label={t('gistCard.edit')}
              >
                <PenLine className="size-3.5" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={handleDelete}
                disabled={isMutating}
                className="app-row-action text-destructive"
                title={t('gistCard.delete')}
                aria-label={t('gistCard.delete')}
              >
                <Trash2 className="size-3.5" />
              </Button>
            </>
          )}
        </div>
      </div>

      {bodyText && <p className="app-list-row-description mt-2.5 line-clamp-2">{bodyText}</p>}

      {tags.length > 0 && (
        <div className="relative z-10 mt-2 flex flex-wrap items-center gap-1.5">
          {tags.slice(0, 6).map((tag) => (
            <button
              key={tag}
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onTagClick?.(tag);
              }}
              className="rounded-xs bg-fill-hover px-1.5 py-0.5 text-caption font-medium text-secondary transition-colors hover:bg-accent-tint hover:text-accent-text"
            >
              #{tag}
            </button>
          ))}
          {tags.length > 6 && (
            <span className="text-caption text-tertiary">+{tags.length - 6}</span>
          )}
        </div>
      )}

      {gist.analysis_failed && (
        <div className="mt-2.5 rounded-md bg-destructive-tint px-3 py-2 text-label-sm text-destructive">
          {gist.analysis_error || t('gistCard.ai-analysis-failed')}
        </div>
      )}
    </article>
  );
};

export const GistCard = React.memo(GistCardComponent);

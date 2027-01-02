import React, { useMemo, useRef, useState } from 'react';
import {
  Download,
  FolderInput,
  LoaderCircle,
  Square,
  SquareCheckBig,
  StarOff,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { useT } from '../i18n/useT';
import { useAppStore } from '../store/useAppStore';
import { useBulkToolbarOffset } from '../hooks/useToastViewportOffset';
import type { GistFolder } from '../types';
import type { GistBulkOperationProgress } from '../types/gistExtensions';
import type { GistExportFormat } from '../features/gists/application/gistExport';
import { flattenFolderTreeOptions } from '../utils/gistFolderUtils';
import { Button } from './ui/button';
import { Input } from './ui/input';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';

export interface GistBulkActionToolbarProps {
  isVisible: boolean;
  selectedCount: number;
  totalVisibleCount: number;
  ownedSelectedCount: number;
  starredSelectedCount: number;
  bulkProgress: GistBulkOperationProgress | null;
  onSelectAll: () => void;
  onClearSelection: () => void;
  onBulkAddTag: (tag: string) => void;
  onBulkExport: (format: GistExportFormat) => void | Promise<void>;
  onBulkUnstar: () => Promise<void>;
  onBulkDelete: () => Promise<void>;
  onCancelBulk: () => void;
  onClose: () => void;
  folders?: GistFolder[];
  onBulkMoveToFolder?: (folderId: string | null) => void | Promise<void>;
}

const EMPTY_FOLDERS: GistFolder[] = [];

export const GistBulkActionToolbar: React.FC<GistBulkActionToolbarProps> = ({
  isVisible,
  selectedCount,
  totalVisibleCount,
  ownedSelectedCount,
  starredSelectedCount,
  bulkProgress,
  onSelectAll,
  onClearSelection,
  onBulkAddTag,
  onBulkExport,
  onBulkUnstar,
  onBulkDelete,
  onCancelBulk,
  onClose,
  folders = EMPTY_FOLDERS,
  onBulkMoveToFolder,
}) => {
  const t = useT('gists');
  const currentView = useAppStore((state) => state.currentView);
  const isGistsViewActive = currentView === 'gists';
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const [tagPopoverOpen, setTagPopoverOpen] = useState(false);
  const [tagDraft, setTagDraft] = useState('');
  const folderOptions = useMemo(() => flattenFolderTreeOptions(folders), [folders]);

  const active = isVisible && isGistsViewActive;
  useBulkToolbarOffset(active, toolbarRef, 72, 16);

  if (!isVisible) return null;

  const isBusy = Boolean(bulkProgress);
  const allSelected = totalVisibleCount > 0 && selectedCount >= totalVisibleCount;

  const handleApplyTag = () => {
    const cleaned = tagDraft.trim().replace(/^#+/, '');
    if (!cleaned) return;
    onBulkAddTag(cleaned);
    setTagDraft('');
    setTagPopoverOpen(false);
  };

  return (
    <div
      ref={toolbarRef}
      role="region"
      aria-label={t('gistBulk.toolbar-aria-label')}
      className="fixed bottom-4 left-1/2 z-toolbar w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-xl border border-default bg-floating px-3.5 py-2.5 shadow-elev-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center rounded-md bg-accent-tint px-2 py-1 text-label-sm font-semibold text-accent-text tabular-nums">
          {t('gistBulk.selected-count', { count: selectedCount })}
        </span>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={isBusy || totalVisibleCount === 0}
          onClick={allSelected ? onClearSelection : onSelectAll}
          className="gap-1.5"
        >
          {allSelected ? (
            <Square className="size-3.5" aria-hidden="true" />
          ) : (
            <SquareCheckBig className="size-3.5" aria-hidden="true" />
          )}
          {allSelected ? t('gistBulk.deselect-all') : t('gistBulk.select-all')}
        </Button>

        <div className="h-4 w-px bg-separator" aria-hidden="true" />

        {bulkProgress ? (
          <div className="flex items-center gap-2.5">
            <LoaderCircle className="size-4 animate-spin text-accent-text" aria-hidden="true" />
            <span className="max-w-[300px] truncate text-label-sm text-foreground tabular-nums">
              {bulkProgress.action === 'export'
                ? t('gistBulk.export-progress-label', {
                    completed: bulkProgress.completed,
                    total: bulkProgress.total,
                  })
                : t('gistBulk.progress-label', {
                    completed: bulkProgress.completed,
                    total: bulkProgress.total,
                  })}
              {bulkProgress.currentGistTitle ? ` · ${bulkProgress.currentGistTitle}` : ''}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onCancelBulk}
              className="gap-1"
            >
              <X className="size-3.5" aria-hidden="true" />
              {t('gistBulk.cancel')}
            </Button>
          </div>
        ) : (
          <>
            <Popover open={tagPopoverOpen} onOpenChange={setTagPopoverOpen}>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={selectedCount === 0}
                  className="gap-1.5"
                >
                  <Tag className="size-3.5" aria-hidden="true" />
                  {t('gistBulk.add-tag')}
                </Button>
              </PopoverTrigger>
              <PopoverContent side="top" align="center" sideOffset={8} className="w-64 p-3">
                <div className="space-y-2">
                  <p className="text-label-sm font-medium text-foreground">
                    {t('gistBulk.add-tag-title')}
                  </p>
                  <div className="flex items-center gap-1.5">
                    <Input
                      value={tagDraft}
                      onChange={(event) => setTagDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                          event.preventDefault();
                          handleApplyTag();
                        }
                      }}
                      placeholder={t('gistTags.tag-placeholder')}
                      aria-label={t('gistTags.tag-placeholder')}
                      className="h-8 flex-1 text-label-sm"
                    />
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      disabled={!tagDraft.trim().replace(/^#+/, '')}
                      onClick={handleApplyTag}
                    >
                      {t('gistBulk.apply')}
                    </Button>
                  </div>
                </div>
              </PopoverContent>
            </Popover>

            {onBulkMoveToFolder && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={selectedCount === 0}
                    className="gap-1.5"
                  >
                    <FolderInput className="size-3.5" aria-hidden="true" />
                    {t('gistFolders.move-to-folder')}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent side="top" align="center">
                  <DropdownMenuItem onClick={() => void onBulkMoveToFolder(null)}>
                    {t('gistFolders.uncategorized')}
                  </DropdownMenuItem>
                  {folderOptions.length > 0 && <DropdownMenuSeparator />}
                  {folderOptions.map((option) => (
                    <DropdownMenuItem
                      key={option.id}
                      onClick={() => void onBulkMoveToFolder(option.id)}
                    >
                      <span style={{ paddingLeft: `${option.depth * 12}px` }} className="truncate">
                        {option.name}
                      </span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={selectedCount === 0}
                  className="gap-1.5"
                >
                  <Download className="size-3.5" aria-hidden="true" />
                  {t('gistBulk.export')}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="center">
                <DropdownMenuItem onClick={() => void onBulkExport('markdown')}>
                  {t('gistBulk.export-markdown')}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => void onBulkExport('json')}>
                  {t('gistBulk.export-json')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => void onBulkExport('vscode-snippets')}>
                  {t('gistBulk.export-vscode-snippets')}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => void onBulkExport('raycast-snippets')}>
                  {t('gistBulk.export-raycast-snippets')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={starredSelectedCount === 0}
              onClick={() => void onBulkUnstar()}
              className="gap-1.5 text-warning"
            >
              <StarOff className="size-3.5" aria-hidden="true" />
              {t('gistBulk.unstar')}
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={ownedSelectedCount === 0}
              onClick={() => void onBulkDelete()}
              className="gap-1.5 text-destructive hover:bg-destructive-tint hover:text-destructive"
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
              {t('gistBulk.delete')}
            </Button>
          </>
        )}

        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={isBusy}
          onClick={onClose}
          aria-label={t('gistBulk.exit-selection')}
          title={t('gistBulk.exit-selection')}
          className="ml-1 text-tertiary hover:text-foreground"
        >
          <X className="size-4" aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
};

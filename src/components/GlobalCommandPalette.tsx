import React, { useEffect, useRef } from 'react';
import {
  Search,
  RefreshCw,
  Bot,
  Zap,
  Sun,
  Moon,
  MonitorCog,
  ArrowLeftRight,
  Bookmark,
  Compass,
  FolderGit2,
  FileCode2,
  GitFork,
  Settings,
  CornerDownLeft,
  ArrowUp,
  ArrowDown,
  Star,
  X,
  Copy,
  LoaderCircle,
  Terminal,
} from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog';
import { IconTooltipButton } from './ui/icon-tooltip';
import { useT } from '../i18n/useT';
import {
  useGlobalCommandPalette,
  useGlobalCommandPaletteTrigger,
} from '../features/command-palette/hooks/useGlobalCommandPalette';
import { useLocalWorkspaceActions } from '../features/repositories/hooks/useLocalWorkspacePlugin';
import { detectDevicePlatformSync } from '../utils/deviceTarget';
import { SmartViewIcon } from './SmartViewIcon';
import type {
  CommandPaletteGroupId,
  CommandPaletteItem,
} from '../features/command-palette/application/commandRegistry';

const ACCENT_ICON_KEYS = new Set([
  'sync',
  'sparkles',
  'zap',
  'bookmark',
  'filter',
  'star',
  'flame',
  'layers',
  'shield',
  'clock',
  'tag',
]);

function renderItemGlyph(item: CommandPaletteItem, isActive: boolean): React.ReactNode {
  const isAccent = ACCENT_ICON_KEYS.has(item.icon);
  const glyphClass = isAccent
    ? 'size-3.5 shrink-0 text-accent-text'
    : `size-3.5 shrink-0 transition-colors ${isActive ? 'text-foreground' : 'text-secondary'}`;

  switch (item.icon) {
    case 'sync':
      return <RefreshCw className={glyphClass} aria-hidden="true" />;
    case 'sparkles':
      return <Bot className={glyphClass} aria-hidden="true" />;
    case 'zap':
      return <Zap className={glyphClass} aria-hidden="true" />;
    case 'sun':
      return <Sun className={glyphClass} aria-hidden="true" />;
    case 'moon':
      return <Moon className={glyphClass} aria-hidden="true" />;
    case 'monitor':
      return <MonitorCog className={glyphClass} aria-hidden="true" />;
    case 'users':
      return <ArrowLeftRight className={glyphClass} aria-hidden="true" />;
    case 'bookmark':
      return <Bookmark className={glyphClass} aria-hidden="true" />;
    case 'filter':
    case 'star':
    case 'flame':
    case 'layers':
    case 'shield':
    case 'clock':
    case 'tag':
      return <SmartViewIcon icon={item.icon} className={glyphClass} />;
    case 'git-fork':
      return <GitFork className={glyphClass} aria-hidden="true" />;
    case 'settings':
    case 'sliders':
      return <Settings className={glyphClass} aria-hidden="true" />;
    case 'repo':
    case 'folder':
      return <FolderGit2 className={glyphClass} aria-hidden="true" />;
    case 'code':
      return <FileCode2 className={glyphClass} aria-hidden="true" />;
    default:
      return <Compass className={glyphClass} aria-hidden="true" />;
  }
}

function renderItemIconBadge(item: CommandPaletteItem, isActive: boolean): React.ReactNode {
  const isAccent = ACCENT_ICON_KEYS.has(item.icon);
  const badgeClasses = isAccent
    ? isActive
      ? 'border-default bg-accent-tint-strong'
      : 'border-subtle bg-accent-tint'
    : isActive
      ? 'border-default bg-raised'
      : 'border-subtle bg-sunken';

  return (
    <span
      className={`flex size-7 shrink-0 items-center justify-center rounded-md border transition-colors ${badgeClasses}`}
      aria-hidden="true"
    >
      {renderItemGlyph(item, isActive)}
    </span>
  );
}

const GROUP_LABEL_KEY: Record<CommandPaletteGroupId, string> = {
  actions: 'commandPalette.group-actions',
  'smart-views': 'commandPalette.group-smart-views',
  navigation: 'commandPalette.group-navigation',
  repositories: 'commandPalette.group-repositories',
  gists: 'commandPalette.group-gists',
};

const GlobalCommandPaletteDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const t = useT('app');
  const { openInEditor, openInTerminal } = useLocalWorkspaceActions();
  const {
    query,
    setQuery,
    groups,
    flatItems,
    activeIndex,
    setActiveIndex,
    executeItem,
    copyItemPrimaryPayload,
    copyingItemId,
  } = useGlobalCommandPalette(true, onClose);
  const isMac = detectDevicePlatformSync() === 'macos';
  const copyShortcutLabel = isMac ? '⌘C' : 'Ctrl+C';

  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    if (!listRef.current) return;
    const activeEl = listRef.current.querySelector<HTMLElement>(
      `[data-command-index="${activeIndex}"]`,
    );
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  const handleClearQuery = () => {
    setQuery('');
    inputRef.current?.focus();
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (flatItems.length === 0) return;
      setActiveIndex((activeIndex + 1) % flatItems.length);
      if (document.activeElement !== inputRef.current) {
        inputRef.current?.focus();
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (flatItems.length === 0) return;
      setActiveIndex((activeIndex - 1 + flatItems.length) % flatItems.length);
      if (document.activeElement !== inputRef.current) {
        inputRef.current?.focus();
      }
      return;
    }
    if (
      (event.ctrlKey || event.metaKey) &&
      !event.shiftKey &&
      !event.altKey &&
      event.key.toLowerCase() === 'c'
    ) {
      const inputEl = inputRef.current;
      const hasInputSelection =
        document.activeElement === inputEl &&
        inputEl !== null &&
        inputEl.selectionStart !== null &&
        inputEl.selectionEnd !== null &&
        inputEl.selectionStart !== inputEl.selectionEnd;
      const hasWindowSelection = Boolean(window.getSelection?.()?.toString());
      if (hasInputSelection || hasWindowSelection) {
        return;
      }
      const target = flatItems[activeIndex];
      if (!target?.copyAction) return;
      event.preventDefault();
      void copyItemPrimaryPayload(target);
      return;
    }
    if (event.key === 'Enter') {
      const activeEl = document.activeElement as HTMLElement | null;
      // When focus is on an independent button (e.g., Clear Query), let Enter trigger that button.
      if (
        activeEl &&
        activeEl !== inputRef.current &&
        activeEl.tagName === 'BUTTON' &&
        activeEl.getAttribute('role') !== 'option'
      ) {
        return;
      }
      const target = flatItems[activeIndex];
      if (!target) return;
      event.preventDefault();
      executeItem(target);
    }
  };

  let flatIndex = -1;
  const listboxId = 'global-command-palette-listbox';
  const hasResults = flatItems.length > 0;
  const activeItem = flatItems[activeIndex];
  const activeOptionId =
    activeItem !== undefined ? `global-command-palette-option-${activeIndex}` : undefined;
  const hasQuery = query.length > 0;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        data-command-palette="true"
        showClose={false}
        onKeyDown={handleKeyDown}
        className="top-[16vh] flex max-h-[min(560px,70vh)] w-[640px] max-w-[calc(100vw-2rem)] translate-y-0 flex-col gap-0 overflow-hidden rounded-2xl border border-default bg-floating p-0 shadow-elev-3"
      >
        <DialogTitle className="sr-only">{t('commandPalette.title')}</DialogTitle>
        <DialogDescription className="sr-only">{t('commandPalette.description')}</DialogDescription>

        {/* Seamless Header Search Bar */}
        <div className="flex shrink-0 items-center gap-3 border-b border-subtle px-4 py-3.5">
          <Search className="size-[18px] shrink-0 text-tertiary" aria-hidden="true" />
          <input
            ref={inputRef}
            data-command-palette-input="true"
            type="text"
            role="combobox"
            aria-expanded={hasResults}
            aria-controls={hasResults ? listboxId : undefined}
            aria-activedescendant={activeOptionId}
            aria-autocomplete="list"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('commandPalette.placeholder')}
            aria-label={t('commandPalette.placeholder')}
            className="h-7 min-w-0 flex-1 rounded-xs border-0 bg-transparent px-1 text-copy text-foreground shadow-none outline-none ring-0 placeholder:text-tertiary focus:outline-none focus:ring-0 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          />
          {hasQuery && (
            <IconTooltipButton
              label={t('commandPalette.clear-query')}
              side="bottom"
              onClick={handleClearQuery}
              className="size-6 shrink-0 rounded-md text-tertiary hover:bg-fill-hover hover:text-foreground"
            >
              <X className="size-3.5" aria-hidden="true" />
            </IconTooltipButton>
          )}
          <kbd className="keycap shrink-0 font-mono">ESC</kbd>
        </div>

        {/* Grouped Command List */}
        {hasResults ? (
          <div
            id={listboxId}
            ref={listRef}
            role="listbox"
            aria-label={t('commandPalette.title')}
            className="command-palette-scroll min-h-0 flex-1 overflow-y-auto px-2 py-2 scroll-py-2"
          >
            {groups.map((group) => (
              <div key={group.id} className="mb-2.5 last:mb-0">
                <div className="flex select-none items-center justify-between px-2.5 pb-1 pt-1.5 text-caption font-medium tracking-[0.02em] text-tertiary">
                  <span>{t(GROUP_LABEL_KEY[group.id])}</span>
                </div>
                <div className="space-y-0.5">
                  {group.items.map((item) => {
                    flatIndex += 1;
                    const currentIndex = flatIndex;
                    const isActive = currentIndex === activeIndex;
                    return (
                      <div
                        key={item.id}
                        id={`global-command-palette-option-${currentIndex}`}
                        tabIndex={-1}
                        role="option"
                        aria-selected={isActive}
                        data-command-index={currentIndex}
                        onMouseEnter={() => setActiveIndex(currentIndex)}
                        onClick={() => executeItem(item)}
                        className={`flex w-full cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 text-start transition-colors ${
                          isActive
                            ? 'bg-fill-selected text-foreground shadow-[inset_0_0_0_1px_var(--border-subtle)]'
                            : 'text-secondary hover:bg-fill-hover hover:text-foreground'
                        }`}
                      >
                        {renderItemIconBadge(item, isActive)}
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-label font-medium text-foreground">
                            {item.title}
                          </div>
                          {item.subtitle && (
                            <div
                              className={`truncate text-caption transition-colors ${
                                isActive ? 'text-secondary' : 'text-tertiary'
                              }`}
                            >
                              {item.subtitle}
                            </div>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          {item.meta && (
                            <span className="inline-flex items-center gap-1 font-mono text-caption tabular-nums text-tertiary">
                              <Star className="size-3 shrink-0" aria-hidden="true" />
                              <span>{item.meta}</span>
                            </span>
                          )}
                          {item.statusBadge && (
                            <span
                              data-command-status-badge={item.statusBadge.tone}
                              title={item.statusBadge.label}
                              className={`max-w-[112px] truncate rounded-sm border px-1.5 py-0.5 text-caption font-medium transition-colors ${
                                item.statusBadge.tone === 'warning'
                                  ? 'border-status-amber/40 bg-warning-tint/60 text-status-amber'
                                  : item.statusBadge.tone === 'success'
                                    ? 'border-status-green/35 bg-success-tint/60 text-status-green'
                                    : 'border-subtle bg-sunken text-secondary'
                              }`}
                            >
                              {item.statusBadge.label}
                            </span>
                          )}
                          {item.badge && (
                            <span
                              className={`max-w-[112px] truncate rounded-sm border px-1.5 py-0.5 text-caption transition-colors ${
                                isActive
                                  ? 'border-default bg-raised text-foreground'
                                  : 'border-subtle bg-sunken text-secondary'
                              }`}
                            >
                              {item.badge}
                            </span>
                          )}
                          {item.shortcut && <kbd className="keycap font-mono">{item.shortcut}</kbd>}
                          {isActive && (
                            <span
                              className="inline-flex size-5 items-center justify-center rounded-xs border border-subtle bg-raised text-secondary"
                              aria-hidden="true"
                            >
                              <CornerDownLeft className="size-3" />
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="command-palette-scroll flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-6 py-12 text-center">
            <div className="mb-3 flex size-10 items-center justify-center rounded-xl border border-subtle bg-sunken text-tertiary">
              <Search className="size-4" aria-hidden="true" />
            </div>
            <div role="status" aria-live="polite">
              <p className="text-label font-medium text-foreground">{t('commandPalette.empty')}</p>
              <p className="mt-1 text-caption text-tertiary">{t('commandPalette.empty-hint')}</p>
            </div>
            {hasQuery && (
              <button
                type="button"
                onClick={handleClearQuery}
                className="mt-3 inline-flex h-7 items-center gap-1.5 rounded-md border border-default bg-raised px-2.5 text-caption font-medium text-secondary transition-colors hover:bg-fill-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
              >
                <X className="size-3" aria-hidden="true" />
                <span>{t('commandPalette.clear-query')}</span>
              </button>
            )}
          </div>
        )}

        {/* Raycast-Style Footer Action Bar */}
        <div className="flex shrink-0 items-center justify-between gap-4 border-t border-subtle bg-sunken/70 px-4 py-2.5 text-caption text-tertiary">
          <div className="flex min-w-0 items-center gap-2">
            {activeItem && (
              <>
                <span className="truncate font-medium text-secondary">
                  {t(GROUP_LABEL_KEY[activeItem.group])}
                </span>
                <span aria-hidden="true" className="text-tertiary/60">
                  ·
                </span>
              </>
            )}
            <span className="shrink-0 tabular-nums">
              {t('commandPalette.result-count', { count: flatItems.length })}
            </span>
          </div>
          <div className="hidden shrink-0 items-center gap-3.5 sm:flex">
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-flex items-center gap-0.5">
                <kbd className="keycap">
                  <ArrowUp className="size-2.5" aria-hidden="true" />
                </kbd>
                <kbd className="keycap">
                  <ArrowDown className="size-2.5" aria-hidden="true" />
                </kbd>
              </span>
              <span>{t('commandPalette.hint-navigate')}</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <kbd className="keycap">
                <CornerDownLeft className="size-2.5" aria-hidden="true" />
              </kbd>
              <span>
                {activeItem?.enterHintKey
                  ? t(activeItem.enterHintKey)
                  : t('commandPalette.hint-select')}
              </span>
            </span>
            {activeItem?.localClone && (
              <>
                <button
                  type="button"
                  data-command-open-editor-btn="true"
                  onClick={() => {
                    void openInEditor(activeItem.localClone!.path);
                    onClose();
                  }}
                  className="inline-flex h-6 items-center gap-1 rounded-md border border-default bg-raised px-2 text-caption font-medium text-foreground transition-colors hover:bg-fill-hover"
                >
                  <FolderGit2 className="size-3" aria-hidden="true" />
                  <span>{t('repositories:localWorkspace.open-in-editor-short')}</span>
                </button>
                <button
                  type="button"
                  data-command-open-terminal-btn="true"
                  onClick={() => {
                    void openInTerminal(activeItem.localClone!.path);
                    onClose();
                  }}
                  className="inline-flex h-6 items-center gap-1 rounded-md border border-default bg-raised px-2 text-caption font-medium text-foreground transition-colors hover:bg-fill-hover"
                >
                  <Terminal className="size-3" aria-hidden="true" />
                  <span>{t('repositories:localWorkspace.open-in-terminal-short')}</span>
                </button>
              </>
            )}
            {activeItem?.copyAction && (
              <button
                type="button"
                data-command-copy-btn="true"
                aria-label={t(activeItem.copyAction.labelKey)}
                disabled={copyingItemId === activeItem.id}
                onClick={() => {
                  void copyItemPrimaryPayload(activeItem);
                }}
                className="inline-flex h-6 items-center gap-1.5 rounded-md border border-default bg-raised px-2 text-caption font-medium text-foreground transition-colors hover:bg-fill-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-60"
              >
                {copyingItemId === activeItem.id ? (
                  <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
                ) : (
                  <Copy className="size-3" aria-hidden="true" />
                )}
                <span>{t(activeItem.copyAction.labelKey)}</span>
                <kbd className="keycap font-mono">{copyShortcutLabel}</kbd>
              </button>
            )}
            <span className="inline-flex items-center gap-1.5">
              <kbd className="keycap font-mono">ESC</kbd>
              <span>{t('commandPalette.hint-close')}</span>
            </span>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};

export const GlobalCommandPalette: React.FC = () => {
  const { isOpen, close } = useGlobalCommandPaletteTrigger();
  if (!isOpen) return null;
  return <GlobalCommandPaletteDialog onClose={close} />;
};

import React, { useEffect, useRef } from 'react';
import {
  Search,
  RefreshCw,
  Bot,
  Sun,
  Moon,
  MonitorCog,
  ArrowLeftRight,
  Bookmark,
  Compass,
  FolderGit2,
  FileCode2,
  Settings,
  CornerDownLeft,
  ArrowUp,
  ArrowDown,
} from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog';
import { useT } from '../i18n/useT';
import {
  useGlobalCommandPalette,
  useGlobalCommandPaletteTrigger,
} from '../features/command-palette/hooks/useGlobalCommandPalette';
import { SmartViewIcon } from './SmartViewIcon';
import type {
  CommandPaletteGroupId,
  CommandPaletteItem,
} from '../features/command-palette/application/commandRegistry';

function renderItemIcon(item: CommandPaletteItem): React.ReactNode {
  switch (item.icon) {
    case 'sync':
      return <RefreshCw className="size-4 shrink-0 text-accent-text" aria-hidden="true" />;
    case 'sparkles':
      return <Bot className="size-4 shrink-0 text-accent-text" aria-hidden="true" />;
    case 'sun':
      return <Sun className="size-4 shrink-0 text-secondary" aria-hidden="true" />;
    case 'moon':
      return <Moon className="size-4 shrink-0 text-secondary" aria-hidden="true" />;
    case 'monitor':
      return <MonitorCog className="size-4 shrink-0 text-secondary" aria-hidden="true" />;
    case 'users':
      return <ArrowLeftRight className="size-4 shrink-0 text-secondary" aria-hidden="true" />;
    case 'bookmark':
      return <Bookmark className="size-4 shrink-0 text-accent-text" aria-hidden="true" />;
    case 'filter':
    case 'star':
    case 'flame':
    case 'layers':
    case 'shield':
    case 'clock':
    case 'tag':
      return <SmartViewIcon icon={item.icon} className="size-4 shrink-0 text-accent-text" />;
    case 'settings':
    case 'sliders':
      return <Settings className="size-4 shrink-0 text-secondary" aria-hidden="true" />;
    case 'repo':
    case 'folder':
      return <FolderGit2 className="size-4 shrink-0 text-secondary" aria-hidden="true" />;
    case 'code':
      return <FileCode2 className="size-4 shrink-0 text-secondary" aria-hidden="true" />;
    default:
      return <Compass className="size-4 shrink-0 text-secondary" aria-hidden="true" />;
  }
}

const GlobalCommandPaletteDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const t = useT('app');
  const { query, setQuery, groups, flatItems, activeIndex, setActiveIndex, executeItem } =
    useGlobalCommandPalette(true, onClose);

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

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (flatItems.length === 0) return;
      setActiveIndex((activeIndex + 1) % flatItems.length);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (flatItems.length === 0) return;
      setActiveIndex((activeIndex - 1 + flatItems.length) % flatItems.length);
      return;
    }
    if (event.key === 'Enter') {
      const target = flatItems[activeIndex];
      if (!target) return;
      event.preventDefault();
      executeItem(target);
    }
  };

  const groupLabelKey: Record<CommandPaletteGroupId, string> = {
    actions: 'commandPalette.group-actions',
    'smart-views': 'commandPalette.group-smart-views',
    navigation: 'commandPalette.group-navigation',
    repositories: 'commandPalette.group-repositories',
    gists: 'commandPalette.group-gists',
  };

  let flatIndex = -1;
  const listboxId = 'global-command-palette-listbox';
  const activeOptionId =
    flatItems[activeIndex] !== undefined
      ? `global-command-palette-option-${activeIndex}`
      : undefined;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        data-command-palette="true"
        showClose={false}
        className="top-[18%] max-w-[640px] translate-y-0 gap-0 overflow-hidden p-0"
      >
        <DialogTitle className="sr-only">{t('commandPalette.title')}</DialogTitle>
        <DialogDescription className="sr-only">{t('commandPalette.description')}</DialogDescription>

        {/* Search Input */}
        <div className="flex items-center gap-2.5 border-b border-subtle px-4 py-3">
          <Search className="size-4 shrink-0 text-tertiary" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listboxId}
            aria-activedescendant={activeOptionId}
            aria-autocomplete="list"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={t('commandPalette.placeholder')}
            aria-label={t('commandPalette.placeholder')}
            className="h-7 flex-1 bg-transparent text-label-lg text-foreground placeholder:text-tertiary focus:outline-none"
          />
          <kbd className="inline-flex h-5 items-center rounded-xs border border-subtle bg-sunken px-1.5 font-mono text-caption text-tertiary">
            ESC
          </kbd>
        </div>

        {/* Grouped Command List */}
        <div
          id={listboxId}
          ref={listRef}
          role="listbox"
          aria-label={t('commandPalette.title')}
          className="max-h-[380px] overflow-y-auto scrollbar-auto p-2"
        >
          {flatItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-10 text-center">
              <p className="text-label text-secondary">{t('commandPalette.empty')}</p>
            </div>
          ) : (
            groups.map((group) => (
              <div key={group.id} className="mb-2 last:mb-0">
                <div className="px-2.5 py-1 text-caption font-medium text-tertiary">
                  {t(groupLabelKey[group.id])}
                </div>
                <div className="space-y-0.5">
                  {group.items.map((item) => {
                    flatIndex += 1;
                    const currentIndex = flatIndex;
                    const isActive = currentIndex === activeIndex;
                    return (
                      <button
                        key={item.id}
                        id={`global-command-palette-option-${currentIndex}`}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        data-command-index={currentIndex}
                        onMouseEnter={() => setActiveIndex(currentIndex)}
                        onClick={() => executeItem(item)}
                        className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors ${
                          isActive
                            ? 'bg-fill-selected text-foreground'
                            : 'text-secondary hover:bg-fill-hover hover:text-foreground'
                        }`}
                      >
                        {renderItemIcon(item)}
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-label font-medium text-foreground">
                            {item.title}
                          </div>
                          {item.subtitle && (
                            <div className="truncate text-caption text-tertiary">
                              {item.subtitle}
                            </div>
                          )}
                        </div>
                        {item.badge && (
                          <span className="shrink-0 rounded-xs bg-fill-hover px-1.5 py-0.5 text-caption text-secondary">
                            {item.badge}
                          </span>
                        )}
                        {isActive && (
                          <CornerDownLeft
                            className="size-3.5 shrink-0 text-tertiary"
                            aria-hidden="true"
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Keyboard Hints Footer */}
        <div className="flex items-center justify-between border-t border-subtle bg-sunken/60 px-4 py-2 text-caption text-tertiary">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <ArrowUp className="size-3" aria-hidden="true" />
              <ArrowDown className="size-3" aria-hidden="true" />
              <span>{t('commandPalette.hint-navigate')}</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <CornerDownLeft className="size-3" aria-hidden="true" />
              <span>{t('commandPalette.hint-select')}</span>
            </span>
          </div>
          <span className="tabular-nums">
            {t('commandPalette.result-count', { count: flatItems.length })}
          </span>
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

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import type { Category } from '../types';
import { useT } from '../i18n/useT';
import { cn } from '../lib/utils';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Listbox } from './ui/listbox';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { CategoryGlyph } from './CategoryGlyph';

export interface CategoryComboboxProps {
  /** Categories already ordered according to workspace `categoryOrder`. */
  categories: Category[];
  /** Selected category name, or `''` for uncategorized / none. */
  value: string;
  onValueChange: (nextCategoryName: string) => void;
  ariaLabel: string;
  placeholder: string;
  emptyOptionLabel?: string;
  includeEmptyOption?: boolean;
  disabled?: boolean;
  className?: string;
}

interface ComboboxOption {
  key: string;
  value: string;
  label: string;
  category?: Category;
}

/**
 * Desktop searchable category combobox that strictly preserves the caller's
 * ordered categories (`categoryOrder`) while providing real-time keyword/name
 * filtering and keyboard navigation (`ArrowDown`, `ArrowUp`, `Enter`, `Escape`).
 */
export const CategoryCombobox: React.FC<CategoryComboboxProps> = ({
  categories,
  value,
  onValueChange,
  ariaLabel,
  placeholder,
  emptyOptionLabel,
  includeEmptyOption = true,
  disabled = false,
  className,
}) => {
  const t = useT('common');
  const [open, setOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listboxId = useId();
  const optionIdPrefix = useId();

  const selectableCategories = useMemo(
    () => categories.filter((cat) => cat.id !== 'all' && cat.name.trim().toLowerCase() !== 'none'),
    [categories],
  );

  const selectedCategory = useMemo(
    () => selectableCategories.find((cat) => cat.name === value) ?? null,
    [selectableCategories, value],
  );

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const options = useMemo<ComboboxOption[]>(() => {
    const list: ComboboxOption[] = [];
    const noneLabel = emptyOptionLabel ?? placeholder;

    if (
      includeEmptyOption &&
      (!normalizedQuery || noneLabel.toLowerCase().includes(normalizedQuery))
    ) {
      list.push({
        key: '__none__',
        value: '',
        label: noneLabel,
      });
    }

    for (const cat of selectableCategories) {
      if (normalizedQuery) {
        const nameMatch = cat.name.toLowerCase().includes(normalizedQuery);
        const keywordMatch = (cat.keywords ?? []).some((kw) =>
          kw.toLowerCase().includes(normalizedQuery),
        );
        if (!nameMatch && !keywordMatch) continue;
      }
      list.push({
        key: cat.id,
        value: cat.name,
        label: cat.name,
        category: cat,
      });
    }

    return list;
  }, [emptyOptionLabel, includeEmptyOption, normalizedQuery, placeholder, selectableCategories]);

  const safeActiveIndex =
    options.length === 0 ? -1 : Math.min(Math.max(activeIndex, 0), options.length - 1);

  useEffect(() => {
    if (!open) {
      setSearchQuery('');
      setActiveIndex(0);
      return;
    }
    const currentSelectedIdx = options.findIndex((opt) => opt.value === value);
    setActiveIndex(currentSelectedIdx >= 0 ? currentSelectedIdx : 0);
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
    // Only reset initial focus/active index when popover opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [normalizedQuery]);

  const handleSelect = (optionValue: string) => {
    onValueChange(optionValue);
    setOpen(false);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (options.length === 0) return;
      setActiveIndex((prev) => (prev + 1) % options.length);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (options.length === 0) return;
      setActiveIndex((prev) => (prev - 1 + options.length) % options.length);
      return;
    }
    if (event.key === 'Enter') {
      if (safeActiveIndex < 0 || !options[safeActiveIndex]) return;
      event.preventDefault();
      handleSelect(options[safeActiveIndex].value);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
    }
  };

  const activeOptionId =
    safeActiveIndex >= 0 && options[safeActiveIndex]
      ? `${optionIdPrefix}-${safeActiveIndex}`
      : undefined;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-controls={open ? listboxId : undefined}
          aria-label={ariaLabel}
          disabled={disabled}
          className={cn(
            'h-control w-full justify-between gap-2 rounded-md border border-default bg-raised px-3 text-label font-normal text-foreground hover:bg-fill-hover',
            className,
          )}
        >
          <span className="flex min-w-0 items-center gap-2 truncate">
            {selectedCategory ? (
              <>
                <CategoryGlyph
                  icon={selectedCategory.icon}
                  name={selectedCategory.name}
                  categoryId={selectedCategory.id}
                />
                <span className="truncate">{selectedCategory.name}</span>
              </>
            ) : (
              <span className="truncate text-tertiary">
                {value || emptyOptionLabel || placeholder}
              </span>
            )}
          </span>
          <ChevronDown className="size-3.5 shrink-0 text-tertiary" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-[var(--radix-popover-trigger-width)] min-w-60 p-1.5"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <div className="relative mb-1.5">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-tertiary"
            aria-hidden="true"
          />
          <Input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded={options.length > 0}
            aria-controls={options.length > 0 ? listboxId : undefined}
            aria-activedescendant={activeOptionId}
            aria-autocomplete="list"
            aria-label={t('categoryCombobox.search-placeholder')}
            placeholder={t('categoryCombobox.search-placeholder')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            className="h-8 pl-8 pr-7 text-label-sm"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                inputRef.current?.focus();
              }}
              aria-label={t('categoryCombobox.clear-search')}
              className="absolute right-1.5 top-1/2 inline-flex size-5 -translate-y-1/2 items-center justify-center rounded-sm text-tertiary transition-colors hover:bg-fill-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          )}
        </div>

        <Listbox
          id={listboxId}
          mode="activedescendant"
          activeOptionId={activeOptionId}
          aria-label={ariaLabel}
          isEmpty={options.length === 0}
          emptyState={
            <div className="px-3 py-4 text-center text-label-sm text-tertiary">
              {t('categoryCombobox.no-matching-categories')}
            </div>
          }
          className="max-h-60 space-y-0.5 overflow-y-auto p-0.5"
        >
          {options.map((option, index) => {
            const isSelected = option.value === value;
            const isActive = index === safeActiveIndex;
            return (
              <div
                key={option.key}
                id={`${optionIdPrefix}-${index}`}
                role="option"
                aria-selected={isSelected}
                data-active={isActive ? 'true' : undefined}
                onMouseEnter={() => setActiveIndex(index)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => handleSelect(option.value)}
                className={cn(
                  'flex cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-label-sm transition-colors',
                  isActive
                    ? 'bg-fill-selected text-foreground'
                    : 'text-secondary hover:bg-fill-hover hover:text-foreground',
                )}
              >
                <span className="flex min-w-0 items-center gap-2 truncate">
                  {option.category ? (
                    <CategoryGlyph
                      icon={option.category.icon}
                      name={option.category.name}
                      categoryId={option.category.id}
                    />
                  ) : null}
                  <span className={cn('truncate', !option.category && 'text-tertiary')}>
                    {option.label}
                  </span>
                </span>
                {isSelected && <Check className="size-3.5 shrink-0 text-accent-text" />}
              </div>
            );
          })}
        </Listbox>
      </PopoverContent>
    </Popover>
  );
};

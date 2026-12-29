import React, { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import type { FacetBucket } from '../utils/repoSearch';

interface SearchFacetGroupProps {
  title: string;
  headingLevel?: 'h2' | 'h3' | 'h4';
  items: readonly FacetBucket[];
  selected: readonly string[];
  onToggle: (value: string) => void;
  maxShown: number;
  filterPlaceholder: string;
  filterAriaLabel: string;
  clearFilterAriaLabel: string;
  showAllLabel: (count: number) => string;
  showLessLabel: string;
  noMatchesLabel: string;
  chipBaseClass: string;
  chipActiveClass: string;
  chipInactiveClass: string;
}

/**
 * Expandable frequency-sorted facet group with repository counts,
 * always-visible active selections, inline substring filtering, and a bounded scroll height.
 */
export const SearchFacetGroup: React.FC<SearchFacetGroupProps> = ({
  title,
  headingLevel = 'h2',
  items,
  selected,
  onToggle,
  maxShown,
  filterPlaceholder,
  filterAriaLabel,
  clearFilterAriaLabel,
  showAllLabel,
  showLessLabel,
  noMatchesLabel,
  chipBaseClass,
  chipActiveClass,
  chipInactiveClass,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [filterQuery, setFilterQuery] = useState('');

  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const visibleItems = useMemo(() => {
    if (expanded) {
      const normalized = filterQuery.trim().toLowerCase();
      if (!normalized) return items;
      return items.filter((item) => item.value.toLowerCase().includes(normalized));
    }

    const topItems = items.slice(0, maxShown);
    const selectedOverflow = items.slice(maxShown).filter((item) => selectedSet.has(item.value));
    return selectedOverflow.length > 0 ? [...topItems, ...selectedOverflow] : topItems;
  }, [expanded, filterQuery, items, maxShown, selectedSet]);

  if (items.length === 0) return null;

  const canToggle = expanded || visibleItems.length < items.length;

  const handleToggleExpand = () => {
    setExpanded((prev) => {
      if (prev) {
        setFilterQuery('');
      }
      return !prev;
    });
  };

  const HeadingTag = headingLevel;

  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-2">
        <HeadingTag className="text-label-sm font-medium text-tertiary">
          {title} <span className="text-tertiary tabular-nums">({items.length})</span>
        </HeadingTag>
        {expanded && (
          <div className="relative w-40 max-w-full shrink-0">
            <Input
              type="text"
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
              placeholder={filterPlaceholder}
              aria-label={filterAriaLabel}
              className="h-6 rounded-sm px-2 pr-6 text-caption"
            />
            {filterQuery && (
              <button
                type="button"
                onClick={() => setFilterQuery('')}
                aria-label={clearFilterAriaLabel}
                className="absolute right-1 top-1/2 -translate-y-1/2 inline-grid size-4 place-items-center rounded-xs text-tertiary hover:bg-fill-hover hover:text-foreground"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            )}
          </div>
        )}
      </div>

      {visibleItems.length > 0 ? (
        <div
          className={`flex flex-wrap gap-1.5${expanded ? ' max-h-48 overflow-y-auto pr-1' : ''}`}
        >
          {visibleItems.map((item) => {
            const active = selectedSet.has(item.value);
            return (
              <Button
                key={item.value}
                type="button"
                onClick={() => onToggle(item.value)}
                aria-pressed={active}
                title={`${item.value} (${item.count})`}
                variant="ghost"
                className={`${chipBaseClass} max-w-full ${
                  active ? chipActiveClass : chipInactiveClass
                }`}
              >
                <span className="truncate">{item.value}</span>
                <span className="shrink-0 text-caption text-tertiary tabular-nums">
                  ({item.count})
                </span>
              </Button>
            );
          })}
        </div>
      ) : (
        <p className="py-1 text-caption text-tertiary">{noMatchesLabel}</p>
      )}

      {canToggle && (
        <button
          type="button"
          onClick={handleToggleExpand}
          aria-expanded={expanded}
          className="mt-1.5 text-label-sm font-medium text-accent-text hover:underline"
        >
          {expanded ? showLessLabel : showAllLabel(items.length)}
        </button>
      )}
    </div>
  );
};

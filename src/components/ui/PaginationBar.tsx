import React from 'react';
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import { Button } from './button';

export type PageNumberItem = number | '…';

export interface PaginationBarLabels {
  first: string;
  previous: string;
  next: string;
  last: string;
}

export interface PaginationBarProps {
  currentPage: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  labels: PaginationBarLabels;
}

// Exported for unit tests; the helper has no JSX so it does not affect Fast Refresh.
// eslint-disable-next-line react-refresh/only-export-components
export function getPageNumbers(currentPage: number, totalPages: number): PageNumberItem[] {
  if (totalPages <= 0) {
    return [];
  }

  const delta = 2;
  const range: number[] = [];
  const rangeWithDots: PageNumberItem[] = [];
  const activePage = Math.max(1, Math.min(currentPage, totalPages));

  for (
    let i = Math.max(2, activePage - delta);
    i <= Math.min(totalPages - 1, activePage + delta);
    i++
  ) {
    range.push(i);
  }

  if (activePage - delta > 2) {
    rangeWithDots.push(1, '…');
  } else {
    rangeWithDots.push(1);
  }

  rangeWithDots.push(...range);

  if (activePage + delta < totalPages - 1) {
    rangeWithDots.push('…', totalPages);
  } else if (totalPages > 1) {
    rangeWithDots.push(totalPages);
  }

  return rangeWithDots;
}

export const PaginationBar: React.FC<PaginationBarProps> = ({
  currentPage,
  totalPages,
  onPageChange,
  labels,
}) => {
  if (totalPages <= 1) {
    return null;
  }

  const clampedPage = Math.max(1, Math.min(currentPage, totalPages));

  const handlePageChange = (page: number) => {
    onPageChange(Math.max(1, Math.min(page, totalPages)));
  };

  return (
    <div className="flex items-center justify-center mt-6">
      <div className="flex items-center gap-1 tabular-nums">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => handlePageChange(1)}
          disabled={clampedPage === 1}
          aria-label={labels.first}
        >
          <ChevronsLeft className="size-4" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => handlePageChange(clampedPage - 1)}
          disabled={clampedPage === 1}
          aria-label={labels.previous}
        >
          <ChevronLeft className="size-4" />
        </Button>

        {getPageNumbers(clampedPage, totalPages).map((page, index) =>
          typeof page === 'number' ? (
            <Button
              key={index}
              type="button"
              variant={page === clampedPage ? 'primary' : 'ghost'}
              aria-current={page === clampedPage ? 'page' : undefined}
              onClick={() => handlePageChange(page)}
              className="min-w-control px-2.5 tabular-nums"
            >
              {page}
            </Button>
          ) : (
            <span key={index} className="px-2 text-label text-tertiary">
              {page}
            </span>
          ),
        )}

        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => handlePageChange(clampedPage + 1)}
          disabled={clampedPage === totalPages}
          aria-label={labels.next}
        >
          <ChevronRight className="size-4" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => handlePageChange(totalPages)}
          disabled={clampedPage === totalPages}
          aria-label={labels.last}
        >
          <ChevronsRight className="size-4" />
        </Button>
      </div>
    </div>
  );
};

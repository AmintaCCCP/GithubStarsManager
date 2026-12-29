import * as React from 'react';
import { cn } from '../../lib/utils';
import { ScrollableRegion } from './scrollable-region';

export interface TableProps extends React.ComponentProps<'table'> {
  /**
   * Accessible label for the outer scrollable container. When provided (or when
   * `regionLabelledBy` is provided), wraps the table in `ScrollableRegion` so
   * keyboard users can focus and scroll overflowing tables (WCAG 2.2 SC 2.1.1).
   */
  regionLabel?: string;
  /** Accessible `aria-labelledby` id for the outer `ScrollableRegion` container. */
  regionLabelledBy?: string;
  /** Extra classes applied to the outer scroll container. */
  containerClassName?: string;
  /** Ref forwarded to the outer scroll container. */
  containerRef?: React.Ref<HTMLDivElement>;
}

const Table = ({
  className,
  regionLabel,
  regionLabelledBy,
  containerClassName,
  containerRef,
  ref,
  ...props
}: TableProps) => {
  const tableEl = (
    <table ref={ref} className={cn('w-full caption-bottom text-label', className)} {...props} />
  );

  if (regionLabel) {
    return (
      <ScrollableRegion
        ref={containerRef}
        aria-label={regionLabel}
        aria-labelledby={regionLabelledBy}
        className={cn('relative w-full overflow-x-auto', containerClassName)}
      >
        {tableEl}
      </ScrollableRegion>
    );
  }

  if (regionLabelledBy) {
    return (
      <ScrollableRegion
        ref={containerRef}
        aria-labelledby={regionLabelledBy}
        className={cn('relative w-full overflow-x-auto', containerClassName)}
      >
        {tableEl}
      </ScrollableRegion>
    );
  }

  return (
    <div ref={containerRef} className={cn('relative w-full overflow-x-auto', containerClassName)}>
      {tableEl}
    </div>
  );
};
Table.displayName = 'Table';

export interface TableCaptionProps extends React.ComponentProps<'caption'> {
  /** Visually hide the caption while exposing it to assistive technologies. */
  srOnly?: boolean;
}

const TableCaption = ({ className, srOnly = false, ref, ...props }: TableCaptionProps) => (
  <caption
    ref={ref}
    className={cn(srOnly ? 'sr-only' : 'mt-2 text-label-sm text-tertiary', className)}
    {...props}
  />
);
TableCaption.displayName = 'TableCaption';

const TableHeader = ({ className, ref, ...props }: React.ComponentProps<'thead'>) => (
  <thead ref={ref} className={cn('[&_tr]:border-b [&_tr]:border-subtle', className)} {...props} />
);
TableHeader.displayName = 'TableHeader';

const TableBody = ({ className, ref, ...props }: React.ComponentProps<'tbody'>) => (
  <tbody ref={ref} className={cn('[&_tr:last-child]:border-0', className)} {...props} />
);
TableBody.displayName = 'TableBody';

const TableRow = ({ className, ref, ...props }: React.ComponentProps<'tr'>) => (
  <tr
    ref={ref}
    className={cn(
      'border-b border-subtle transition-[background-color] duration-micro ease-out-subtle hover:duration-instant hover:bg-fill-hover',
      className,
    )}
    {...props}
  />
);
TableRow.displayName = 'TableRow';

const TableHead = ({ className, scope = 'col', ref, ...props }: React.ComponentProps<'th'>) => (
  <th
    ref={ref}
    scope={scope}
    className={cn(
      'h-9 px-2 text-left align-middle text-label-sm font-medium text-tertiary [&:has([role=checkbox])]:pr-0',
      className,
    )}
    {...props}
  />
);
TableHead.displayName = 'TableHead';

const TableCell = ({ className, ref, ...props }: React.ComponentProps<'td'>) => (
  <td
    ref={ref}
    className={cn('p-2 align-middle [&:has([role=checkbox])]:pr-0', className)}
    {...props}
  />
);
TableCell.displayName = 'TableCell';

export { Table, TableCaption, TableHeader, TableBody, TableHead, TableRow, TableCell };

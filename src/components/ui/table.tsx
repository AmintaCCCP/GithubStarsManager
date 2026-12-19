import * as React from 'react';
import { cn } from '../../lib/utils';

const Table = ({ className, ref, ...props }: React.ComponentProps<'table'>) => (
  <div className="relative w-full overflow-x-auto">
    <table ref={ref} className={cn('w-full caption-bottom text-label', className)} {...props} />
  </div>
);
Table.displayName = 'Table';

const TableHeader = ({ className, ref, ...props }: React.ComponentProps<'thead'>) => (
  <thead ref={ref} className={cn('[&_tr]:border-b [&_tr]:border-subtle', className)} {...props} />
);
TableHeader.displayName = 'TableHeader';

const TableBody = ({ className, ref, ...props }: React.ComponentProps<'tbody'>) => (
  <tbody ref={ref} className={cn('[&_tr:last-child]:border-0', className)} {...props} />
);
TableBody.displayName = 'TableBody';

const TableFooter = ({ className, ref, ...props }: React.ComponentProps<'tfoot'>) => (
  <tfoot ref={ref} className={cn('border-t border-subtle bg-sunken font-medium [&>tr]:last:border-b-0', className)} {...props} />
);
TableFooter.displayName = 'TableFooter';

const TableRow = ({ className, ref, ...props }: React.ComponentProps<'tr'>) => (
  <tr ref={ref} className={cn('border-b border-subtle transition-[background-color] duration-micro ease-out-subtle hover:duration-instant hover:bg-fill-hover', className)} {...props} />
);
TableRow.displayName = 'TableRow';

const TableHead = ({ className, ref, ...props }: React.ComponentProps<'th'>) => (
  <th
    ref={ref}
    className={cn('h-9 px-2 text-left align-middle text-label-sm font-medium text-tertiary [&:has([role=checkbox])]:pr-0', className)}
    {...props}
  />
);
TableHead.displayName = 'TableHead';

const TableCell = ({ className, ref, ...props }: React.ComponentProps<'td'>) => (
  <td ref={ref} className={cn('p-2 align-middle [&:has([role=checkbox])]:pr-0', className)} {...props} />
);
TableCell.displayName = 'TableCell';

const TableCaption = ({ className, ref, ...props }: React.ComponentProps<'caption'>) => (
  <caption ref={ref} className={cn('mt-4 text-sm text-muted-foreground', className)} {...props} />
);
TableCaption.displayName = 'TableCaption';

export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
};

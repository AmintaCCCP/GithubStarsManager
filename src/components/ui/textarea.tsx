import * as React from 'react';
import { cn } from '../../lib/utils';

const Textarea = ({ className, ref, ...props }: React.ComponentProps<'textarea'>) => (
  <textarea
    ref={ref}
    className={cn(
      'field-surface flex min-h-20 w-full rounded-md px-2.5 py-2 text-base md:text-label text-foreground placeholder:text-tertiary disabled:cursor-not-allowed disabled:opacity-50',
      className,
    )}
    {...props}
  />
);
Textarea.displayName = 'Textarea';

export { Textarea };

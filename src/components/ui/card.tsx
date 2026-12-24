import * as React from 'react';
import { cn } from '../../lib/utils';

const Card = ({ className, ref, ...props }: React.ComponentProps<'div'>) => (
  <div
    ref={ref}
    className={cn(
      'flex flex-col gap-5 rounded-lg bg-raised py-5 text-card-foreground shadow-elev-1',
      className,
    )}
    {...props}
  />
);
Card.displayName = 'Card';

export { Card };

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

const CardPrimaryTrigger = ({
  className,
  type = 'button',
  ref,
  ...props
}: React.ComponentProps<'button'>) => (
  <button
    ref={ref}
    type={type}
    className={cn(
      'inline-flex max-w-full cursor-pointer items-center rounded-xs text-left font-inherit text-inherit',
      'after:absolute after:inset-0 after:z-0 after:content-[""]',
      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1',
      className,
    )}
    {...props}
  />
);
CardPrimaryTrigger.displayName = 'CardPrimaryTrigger';

export { Card, CardPrimaryTrigger };

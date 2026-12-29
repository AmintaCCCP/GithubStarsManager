import * as React from 'react';
import { useScrollbarFlash } from '../hooks/useScrollbarFlash';
import { cn } from '../lib/utils';

type ContextSidebarBodyBaseProps = Omit<
  React.HTMLAttributes<HTMLElement>,
  'aria-label' | 'aria-labelledby'
>;

type ContextSidebarBodyDivProps = ContextSidebarBodyBaseProps & {
  as?: 'div';
  'aria-label'?: string;
  'aria-labelledby'?: string;
};

type ContextSidebarBodyNavProps = ContextSidebarBodyBaseProps & {
  as: 'nav';
} & (
    | { 'aria-label': string; 'aria-labelledby'?: string }
    | { 'aria-label'?: string; 'aria-labelledby': string }
  );

export type ContextSidebarBodyProps = ContextSidebarBodyDivProps | ContextSidebarBodyNavProps;

export const ContextSidebarBody: React.FC<ContextSidebarBodyProps> = ({
  as: Component = 'div',
  className,
  onScroll,
  children,
  ...props
}) => {
  const { isScrolling, handleScroll } = useScrollbarFlash(true);

  return (
    <Component
      className={cn(
        'context-sidebar-body scrollbar-on-scroll mask-fade-bottom',
        isScrolling && 'scrolling',
        className,
      )}
      onScroll={(event) => {
        handleScroll();
        onScroll?.(event);
      }}
      {...props}
    >
      {children}
    </Component>
  );
};

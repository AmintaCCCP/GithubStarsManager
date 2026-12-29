import * as React from 'react';
import { cn } from '../../lib/utils';

type AccessibleRegionName =
  | { 'aria-label': string; 'aria-labelledby'?: string }
  | { 'aria-labelledby': string; 'aria-label'?: string };

type ScrollableDivProps = {
  as?: 'div';
  ref?: React.Ref<HTMLDivElement>;
} & Omit<React.ComponentPropsWithoutRef<'div'>, 'aria-label' | 'aria-labelledby'> &
  AccessibleRegionName;

type ScrollablePreProps = {
  as: 'pre';
  ref?: React.Ref<HTMLPreElement>;
} & Omit<React.ComponentPropsWithoutRef<'pre'>, 'aria-label' | 'aria-labelledby'> &
  AccessibleRegionName;

export type ScrollableRegionProps = ScrollableDivProps | ScrollablePreProps;

const SCROLLABLE_REGION_FOCUS_CLASS =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset';

/**
 * Shared keyboard-accessible scrollable read-only region primitive
 * (WCAG 2.2 SC 2.1.1 Keyboard, SC 1.3.1 Info and Relationships, SC 2.4.7 Focus Visible).
 *
 * Guarantees `tabIndex={0}`, `role="region"`, a required accessible name
 * (`aria-label` or `aria-labelledby`), and a high-contrast inset `:focus-visible` ring.
 */
export function ScrollableRegion(props: ScrollableRegionProps) {
  if (props.as === 'pre') {
    const { as: _as, className, tabIndex = 0, role = 'region', ref, ...rest } = props;
    void _as;
    return (
      <pre
        ref={ref}
        role={role}
        tabIndex={tabIndex}
        className={cn(SCROLLABLE_REGION_FOCUS_CLASS, className)}
        {...rest}
      />
    );
  }

  const { as: _as, className, tabIndex = 0, role = 'region', ref, ...rest } = props;
  void _as;
  return (
    <div
      ref={ref}
      role={role}
      tabIndex={tabIndex}
      className={cn(SCROLLABLE_REGION_FOCUS_CLASS, className)}
      {...rest}
    />
  );
}
ScrollableRegion.displayName = 'ScrollableRegion';

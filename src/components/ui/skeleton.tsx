import * as React from 'react';
import { cn } from '../../lib/utils';

export type SkeletonProps = React.HTMLAttributes<HTMLDivElement>;

export const Skeleton: React.FC<SkeletonProps> = ({
  className,
  'aria-hidden': ariaHidden = true,
  ...props
}) => (
  <div
    data-slot="skeleton"
    aria-hidden={ariaHidden}
    className={cn('motion-safe:animate-pulse rounded-md bg-fill-hover', className)}
    {...props}
  />
);

export const AppShellSkeleton: React.FC<{ label: string; className?: string }> = ({
  label,
  className,
}) => (
  <div
    className={cn('min-h-screen bg-navigator text-foreground flex flex-col', className)}
    role="status"
    aria-live="polite"
  >
    <span className="sr-only">{label}</span>
    {/* Top header shell */}
    <div className="flex h-[var(--app-header-height)] shrink-0 items-center justify-between border-b border-subtle px-4">
      <div className="flex items-center gap-6">
        <div className="flex items-center gap-2">
          <Skeleton className="size-6 rounded-md" />
          <Skeleton className="h-4 w-36" />
        </div>
        <div className="hidden md:flex items-center gap-4">
          <Skeleton className="h-3.5 w-20" />
          <Skeleton className="h-3.5 w-20" />
          <Skeleton className="h-3.5 w-20" />
          <Skeleton className="h-3.5 w-16" />
        </div>
      </div>
      <div className="flex items-center gap-2">
        <Skeleton className="size-7 rounded-md" />
        <Skeleton className="h-7 w-24 rounded-md" />
      </div>
    </div>

    {/* Main workspace shell */}
    <div className="flex flex-1 min-h-0">
      {/* Sidebar */}
      <aside className="hidden lg:flex w-[var(--app-sidebar-width)] shrink-0 flex-col gap-3 border-r border-subtle p-3">
        <Skeleton className="h-3.5 w-24" />
        <div className="flex flex-col gap-1.5">
          <Skeleton className="h-7 w-full rounded-md" />
          <Skeleton className="h-7 w-5/6 rounded-md" />
          <Skeleton className="h-7 w-4/5 rounded-md" />
          <Skeleton className="h-7 w-3/4 rounded-md" />
          <Skeleton className="h-7 w-5/6 rounded-md" />
        </div>
      </aside>

      {/* Content area */}
      <div className="flex-1 p-5">
        <div className="mx-auto flex max-w-6xl flex-col gap-4">
          {/* Search / toolbar strip */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Skeleton className="h-8 w-full max-w-md rounded-md" />
            <div className="flex items-center gap-2">
              <Skeleton className="h-8 w-24 rounded-md" />
              <Skeleton className="h-8 w-20 rounded-md" />
            </div>
          </div>

          {/* Repository card rows */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {[0, 1, 2, 3].map((index) => (
              <div
                key={index}
                className="flex flex-col gap-3 rounded-lg border border-subtle bg-paper p-4 shadow-elev-0"
              >
                <div className="flex items-start gap-2.5">
                  <Skeleton className="size-7 shrink-0 rounded-sm" />
                  <div className="flex-1 space-y-1.5">
                    <Skeleton className="h-4 w-40" />
                    <Skeleton className="h-3 w-24" />
                  </div>
                  <Skeleton className="h-6 w-14 rounded-full" />
                </div>
                <div className="space-y-1.5">
                  <Skeleton className="h-3.5 w-full" />
                  <Skeleton className="h-3.5 w-2/3" />
                </div>
                <div className="flex items-center gap-2 pt-1">
                  <Skeleton className="h-5 w-16 rounded-xs" />
                  <Skeleton className="h-5 w-14 rounded-xs" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  </div>
);

export const ViewContentSkeleton: React.FC<{ label: string; className?: string }> = ({
  label,
  className,
}) => (
  <div
    className={cn('mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-5', className)}
    role="status"
    aria-live="polite"
  >
    <span className="sr-only">{label}</span>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <Skeleton className="h-6 w-44" />
      <div className="flex items-center gap-2">
        <Skeleton className="h-8 w-28 rounded-md" />
        <Skeleton className="h-8 w-24 rounded-md" />
      </div>
    </div>
    <div className="flex flex-col gap-3">
      {['w-56', 'w-48', 'w-64', 'w-52'].map((titleWidth, index) => (
        <div
          key={index}
          className="flex flex-col gap-2.5 rounded-lg border border-subtle bg-paper p-4 shadow-elev-0"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Skeleton className="size-6 shrink-0 rounded-sm" />
              <Skeleton className={cn('h-4', titleWidth)} />
            </div>
            <div className="flex items-center gap-2">
              <Skeleton className="h-6 w-16 rounded-full" />
              <Skeleton className="h-6 w-20 rounded-full" />
            </div>
          </div>
          <div className="space-y-1.5 pl-8">
            <Skeleton className="h-3.5 w-3/4" />
            <Skeleton className="h-3.5 w-1/2" />
          </div>
        </div>
      ))}
    </div>
  </div>
);

const DISCOVERY_SKELETON_ROWS = [
  { titleWidth: 'w-56', line1Width: 'w-3/4', line2Width: 'w-1/2' },
  { titleWidth: 'w-48', line1Width: 'w-2/3', line2Width: 'w-2/5' },
  { titleWidth: 'w-64', line1Width: 'w-4/5', line2Width: 'w-1/2' },
  { titleWidth: 'w-52', line1Width: 'w-3/5', line2Width: 'w-1/3' },
] as const;

export const DiscoveryCardSkeletonList: React.FC<{
  primaryStatus: string;
  secondaryStatus?: string;
  className?: string;
}> = ({ primaryStatus, secondaryStatus, className }) => (
  <div className={cn('flex flex-col gap-3', className)} role="status" aria-live="polite">
    <div className="flex items-center gap-2.5 rounded-lg border border-subtle bg-paper px-3 py-2 text-label-sm text-secondary shadow-elev-0">
      <span
        aria-hidden="true"
        className="size-2 shrink-0 rounded-full bg-accent-solid/60 motion-safe:animate-pulse"
      />
      <span className="font-medium text-foreground">{primaryStatus}</span>
      {secondaryStatus ? (
        <span className="truncate text-tertiary tabular-nums">{secondaryStatus}</span>
      ) : null}
    </div>
    <div className="flex flex-col gap-2.5">
      {DISCOVERY_SKELETON_ROWS.map((row, index) => (
        <div
          key={index}
          className="app-list-row app-discovery-card ui-card flex items-start gap-3 p-4"
        >
          <Skeleton className="size-7 shrink-0 rounded-full mt-0.5" />
          <div className="min-w-0 flex-1 flex flex-col gap-2.5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <Skeleton className="size-5 shrink-0 rounded-sm" />
                <Skeleton className={cn('h-4 max-w-full', row.titleWidth)} />
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <Skeleton className="h-6 w-16 rounded-full" />
                <Skeleton className="h-6 w-20 rounded-full" />
              </div>
            </div>
            <div className="flex flex-col gap-1.5 pl-7">
              <Skeleton className={cn('h-3.5', row.line1Width)} />
              <Skeleton className={cn('h-3.5', row.line2Width)} />
            </div>
          </div>
        </div>
      ))}
    </div>
  </div>
);

export const CodeSearchSkeletonList: React.FC<{
  label: string;
  className?: string;
}> = ({ label, className }) => (
  <div className={cn('space-y-3', className)} role="status" aria-live="polite">
    <div className="flex items-center gap-2.5 rounded-lg border border-subtle bg-paper px-3 py-2 text-label-sm text-secondary shadow-elev-0">
      <span
        aria-hidden="true"
        className="size-2 shrink-0 rounded-full bg-accent-solid/60 motion-safe:animate-pulse"
      />
      <span>{label}</span>
    </div>
    {['w-48', 'w-56', 'w-44'].map((repoWidth, index) => (
      <div
        key={index}
        className="rounded-lg bg-paper p-3.5 shadow-elev-0 space-y-2.5"
      >
        <div className="flex flex-wrap items-center gap-2">
          <Skeleton className="size-4 shrink-0 rounded-xs" />
          <Skeleton className={cn('h-4', repoWidth)} />
          <Skeleton className="h-4 w-12 rounded-xs" />
          <Skeleton className="h-4 w-16 rounded-xs" />
        </div>
        <Skeleton className="h-3.5 w-2/3" />
        <div className="rounded-md border border-subtle bg-sunken p-3 space-y-2">
          <Skeleton className="h-3 w-5/6" />
          <Skeleton className="h-3 w-3/4" />
          <Skeleton className="h-3 w-2/3" />
        </div>
        <div className="flex justify-end">
          <Skeleton className="h-3.5 w-28" />
        </div>
      </div>
    ))}
  </div>
);

export const DocumentSkeleton: React.FC<{
  label: string;
  compact?: boolean;
  className?: string;
}> = ({ label, compact = false, className }) => (
  <div
    className={cn(
      'w-full space-y-4',
      compact ? 'py-2' : 'mx-auto max-w-3xl py-4',
      className,
    )}
    role="status"
    aria-live="polite"
  >
    <span className="sr-only">{label}</span>
    <Skeleton className={cn('h-6', compact ? 'w-1/2' : 'w-2/5')} />
    <div className="space-y-2">
      <Skeleton className="h-3.5 w-full" />
      <Skeleton className="h-3.5 w-11/12" />
      <Skeleton className="h-3.5 w-4/5" />
    </div>
    {!compact && (
      <>
        <div className="rounded-lg border border-subtle bg-sunken p-4 space-y-2">
          <Skeleton className="h-3 w-3/4" />
          <Skeleton className="h-3 w-2/3" />
          <Skeleton className="h-3 w-1/2" />
        </div>
        <Skeleton className="h-5 w-1/3" />
        <div className="space-y-2">
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="h-3.5 w-5/6" />
          <Skeleton className="h-3.5 w-3/5" />
        </div>
      </>
    )}
  </div>
);

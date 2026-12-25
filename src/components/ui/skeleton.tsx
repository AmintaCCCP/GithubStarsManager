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
    <div className="flex h-(--app-header-height) shrink-0 items-center justify-between border-b border-subtle px-4">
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
      <aside className="hidden lg:flex w-(--app-sidebar-width) shrink-0 flex-col gap-3 border-r border-subtle p-3">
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
      <div key={index} className="rounded-lg bg-paper p-3.5 shadow-elev-0 space-y-2.5">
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
    className={cn('w-full space-y-4', compact ? 'py-2' : 'mx-auto max-w-3xl py-4', className)}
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

const TIMELINE_SKELETON_ROWS = [
  {
    titleWidth: 'w-44',
    badgeWidth: 'w-14',
    line1Width: 'w-full',
    line2Width: 'w-4/5',
    pill1Width: 'w-24',
    pill2Width: 'w-20',
  },
  {
    titleWidth: 'w-52',
    badgeWidth: 'w-16',
    line1Width: 'w-11/12',
    line2Width: 'w-3/4',
    pill1Width: 'w-28',
    pill2Width: 'w-20',
  },
  {
    titleWidth: 'w-40',
    badgeWidth: 'w-12',
    line1Width: 'w-5/6',
    line2Width: 'w-2/3',
    pill1Width: 'w-24',
    pill2Width: 'w-24',
  },
  {
    titleWidth: 'w-48',
    badgeWidth: 'w-14',
    line1Width: 'w-full',
    line2Width: 'w-3/5',
    pill1Width: 'w-20',
    pill2Width: 'w-24',
  },
] as const;

export const TimelineCardSkeletonList: React.FC<{
  label: string;
  count?: number;
  compact?: boolean;
  className?: string;
}> = ({ label, count, compact = false, className }) => {
  const rowCount = count ?? (compact ? 3 : 4);
  const rows = Array.from(
    { length: rowCount },
    (_, index) => TIMELINE_SKELETON_ROWS[index % TIMELINE_SKELETON_ROWS.length],
  );

  return (
    <div
      data-slot="timeline-card-skeleton-list"
      className={cn('flex flex-col gap-3', className)}
      role="status"
      aria-live="polite"
    >
      <div className="flex items-center gap-2.5 rounded-lg border border-subtle bg-paper px-3 py-2 text-label-sm text-secondary shadow-elev-0">
        <span
          aria-hidden="true"
          className="size-2 shrink-0 rounded-full bg-accent-solid/60 motion-safe:animate-pulse"
        />
        <span>{label}</span>
      </div>
      <div className={cn('flex flex-col', compact ? 'gap-2' : 'gap-3')}>
        {rows.map((row, index) => (
          <div
            key={index}
            data-slot="timeline-card-skeleton"
            className={cn(
              'rounded-xl border border-subtle bg-paper shadow-elev-0',
              compact ? 'p-3' : 'p-4',
            )}
          >
            <div className="flex items-start gap-3">
              {!compact && <Skeleton className="size-8 shrink-0 rounded-lg" />}
              <div className="min-w-0 flex-1">
                <div className={cn('flex items-center gap-2.5', compact ? 'mb-2' : 'mb-2.5')}>
                  <Skeleton className={cn('h-4 max-w-full', row.titleWidth)} />
                  <Skeleton className={cn('h-4 shrink-0 rounded-full', row.badgeWidth)} />
                </div>
                <div className={cn('flex flex-col gap-2', !compact && 'mb-3.5')}>
                  <Skeleton className={cn('h-3', row.line1Width)} />
                  <Skeleton className={cn('h-3', row.line2Width)} />
                </div>
                {!compact && (
                  <div className="flex items-center gap-2">
                    <Skeleton className={cn('h-5 rounded-full', row.pill1Width)} />
                    <Skeleton className={cn('h-5 rounded-full', row.pill2Width)} />
                  </div>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

const SETTINGS_SECTION_GROUPS = [
  {
    headingWidth: 'w-36',
    subheadingWidth: 'w-64',
    rows: [
      { titleWidth: 'w-40', descWidth: 'w-60', controlClass: 'h-6 w-11 rounded-full' },
      { titleWidth: 'w-32', descWidth: 'w-52', controlClass: 'h-7 w-28 rounded-md' },
      { titleWidth: 'w-44', descWidth: 'w-64', controlClass: 'h-6 w-11 rounded-full' },
    ],
  },
  {
    headingWidth: 'w-44',
    subheadingWidth: 'w-56',
    rows: [
      { titleWidth: 'w-36', descWidth: 'w-56', controlClass: 'h-7 w-24 rounded-md' },
      { titleWidth: 'w-48', descWidth: 'w-64', controlClass: 'h-6 w-11 rounded-full' },
    ],
  },
] as const;

export const SettingsSectionSkeleton: React.FC<{
  label: string;
  className?: string;
}> = ({ label, className }) => (
  <div
    data-slot="settings-section-skeleton"
    className={cn('flex flex-col gap-6 py-1', className)}
    role="status"
    aria-live="polite"
  >
    <span className="sr-only">{label}</span>
    {SETTINGS_SECTION_GROUPS.map((group, groupIndex) => (
      <div key={groupIndex} className="space-y-3">
        <div className="space-y-1.5">
          <Skeleton className={cn('h-4 max-w-full', group.headingWidth)} />
          <Skeleton className={cn('h-3 max-w-full', group.subheadingWidth)} />
        </div>
        <div className="overflow-hidden rounded-lg border border-subtle bg-paper shadow-elev-0 divide-y divide-subtle">
          {group.rows.map((row, rowIndex) => (
            <div key={rowIndex} className="flex items-center justify-between gap-4 px-4 py-3.5">
              <div className="min-w-0 flex-1 space-y-1.5">
                <Skeleton className={cn('h-3.5 max-w-full', row.titleWidth)} />
                <Skeleton className={cn('h-3 max-w-full', row.descWidth)} />
              </div>
              <Skeleton className={cn('shrink-0', row.controlClass)} />
            </div>
          ))}
        </div>
      </div>
    ))}
  </div>
);

const PLUGIN_SKELETON_ROWS = [
  { nameWidth: 'w-36', desc1Width: 'w-3/4', desc2Width: 'w-1/2' },
  { nameWidth: 'w-44', desc1Width: 'w-4/5', desc2Width: 'w-2/5' },
  { nameWidth: 'w-32', desc1Width: 'w-2/3', desc2Width: 'w-1/2' },
] as const;

export const PluginListSkeleton: React.FC<{
  label: string;
  count?: number;
  className?: string;
}> = ({ label, count = 3, className }) => {
  const rows = Array.from(
    { length: count },
    (_, index) => PLUGIN_SKELETON_ROWS[index % PLUGIN_SKELETON_ROWS.length],
  );

  return (
    <div
      data-slot="plugin-list-skeleton"
      className={cn('flex flex-col gap-3', className)}
      role="status"
      aria-live="polite"
    >
      <div className="flex items-center gap-2.5 rounded-lg border border-subtle bg-paper px-3 py-2 text-label-sm text-secondary shadow-elev-0">
        <span
          aria-hidden="true"
          className="size-2 shrink-0 rounded-full bg-accent-solid/60 motion-safe:animate-pulse"
        />
        <span>{label}</span>
      </div>
      <div className="overflow-hidden rounded-lg border border-subtle bg-paper shadow-elev-0 divide-y divide-subtle">
        {rows.map((row, index) => (
          <div
            key={index}
            data-slot="plugin-list-skeleton-row"
            className="flex items-start justify-between gap-4 px-3.5 py-3"
          >
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <Skeleton className="size-4 shrink-0 rounded-sm" />
                <Skeleton className={cn('h-4 max-w-full', row.nameWidth)} />
                <Skeleton className="h-3.5 w-12 shrink-0 rounded-xs" />
                <Skeleton className="h-4 w-14 shrink-0 rounded-full" />
              </div>
              <div className="space-y-1.5">
                <Skeleton className={cn('h-3', row.desc1Width)} />
                <Skeleton className={cn('h-3', row.desc2Width)} />
              </div>
            </div>
            <Skeleton className="h-7 w-20 shrink-0 rounded-md" />
          </div>
        ))}
      </div>
    </div>
  );
};

const SIMILAR_REPO_SKELETON_ITEMS = [
  { titleWidth: 'w-44', line1Width: 'w-full', line2Width: 'w-4/5' },
  { titleWidth: 'w-36', line1Width: 'w-11/12', line2Width: 'w-2/3' },
  { titleWidth: 'w-48', line1Width: 'w-5/6', line2Width: 'w-3/4' },
  { titleWidth: 'w-40', line1Width: 'w-full', line2Width: 'w-3/5' },
] as const;

export const SimilarRepositoriesSkeleton: React.FC<{
  label: string;
  viewMode?: 'grid' | 'list';
  className?: string;
}> = ({ label, viewMode = 'grid', className }) => (
  <div
    data-slot="similar-repositories-skeleton"
    data-testid="similar-view-loading-skeleton"
    className={cn('flex flex-col gap-3', className)}
    role="status"
    aria-live="polite"
  >
    <div className="flex items-center gap-2.5 rounded-lg border border-subtle bg-paper px-3.5 py-2.5 text-label-sm text-secondary shadow-elev-0">
      <span
        aria-hidden="true"
        className="size-2 shrink-0 rounded-full bg-accent-solid/70 motion-safe:animate-pulse"
      />
      <span>{label}</span>
    </div>
    <div
      className={cn(
        viewMode === 'list' ? 'flex flex-col gap-2.5' : 'grid grid-cols-1 gap-3 md:grid-cols-2',
      )}
    >
      {SIMILAR_REPO_SKELETON_ITEMS.map((item, index) => (
        <div
          key={index}
          data-slot="similar-repository-skeleton-card"
          className="flex flex-col gap-3 rounded-lg border border-subtle bg-paper p-4 shadow-elev-0"
        >
          <div className="flex items-start gap-2.5">
            <Skeleton className="size-7 shrink-0 rounded-sm" />
            <div className="flex-1 space-y-1.5">
              <Skeleton className={cn('h-4 max-w-full', item.titleWidth)} />
              <Skeleton className="h-3 w-24" />
            </div>
            <Skeleton className="h-6 w-14 shrink-0 rounded-full" />
          </div>
          <div className="space-y-1.5">
            <Skeleton className={cn('h-3.5', item.line1Width)} />
            <Skeleton className={cn('h-3.5', item.line2Width)} />
          </div>
          <div className="flex items-center gap-2 pt-0.5">
            <Skeleton className="h-5 w-16 rounded-xs" />
            <Skeleton className="h-5 w-14 rounded-xs" />
            <Skeleton className="h-5 w-12 rounded-xs" />
          </div>
        </div>
      ))}
    </div>
  </div>
);

import React from 'react';
import { cn } from '../../lib/utils';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '../ui/accordion';

interface SettingsPageStackProps {
  children: React.ReactNode;
  className?: string;
}

/** Vertical stack for preference sections with consistent 24px spacing. */
export const SettingsPageStack: React.FC<SettingsPageStackProps> = ({ children, className }) => (
  <div className={cn('flex flex-col gap-6', className)}>{children}</div>
);

interface SettingsSectionProps {
  title?: React.ReactNode;
  titleId?: string;
  headingLevel?: 'h2' | 'h3';
  description?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}

/**
 * Grouped desktop preferences section with a quiet 12px tertiary header
 * above a surface-raised card container.
 */
export const SettingsSection: React.FC<SettingsSectionProps> = ({
  title,
  titleId,
  headingLevel = 'h2',
  description,
  actions,
  children,
  className,
}) => {
  const HeadingTag = headingLevel;
  return (
    <section className={cn('flex flex-col gap-2', className)}>
      {(title || actions || description) && (
        <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2 px-0.5">
          <div className="min-w-0 flex-1">
            {title && (
              <HeadingTag id={titleId} className="text-label-sm font-medium text-tertiary">
                {title}
              </HeadingTag>
            )}
            {description && <p className="mt-0.5 text-label-sm text-secondary">{description}</p>}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
};

interface SettingsSubheadingProps {
  as?: 'h3' | 'h4';
  id?: string;
  children: React.ReactNode;
  className?: string;
}

/**
 * Semantic subheading inside a `SettingsSection` (`<h2>`), defaulting to `<h3>`
 * so settings cards maintain a continuous heading outline without skipping levels.
 */
export const SettingsSubheading: React.FC<SettingsSubheadingProps> = ({
  as: HeadingTag = 'h3',
  id,
  children,
  className,
}) => (
  <HeadingTag id={id} className={cn('text-label font-medium text-foreground', className)}>
    {children}
  </HeadingTag>
);

interface SettingsCardProps {
  children: React.ReactNode;
  className?: string;
  'data-testid'?: string;
}

/** Grouped card container (`rounded-lg bg-raised shadow-elev-1 overflow-hidden`). */
export const SettingsCard: React.FC<SettingsCardProps> = ({
  children,
  className,
  'data-testid': testId,
}) => (
  <div
    data-testid={testId}
    className={cn('overflow-hidden rounded-lg bg-raised shadow-elev-1', className)}
  >
    {children}
  </div>
);

interface SettingsDividerProps {
  className?: string;
}

/** Full-width 1px hairline separator between grouped settings rows. */
export const SettingsDivider: React.FC<SettingsDividerProps> = ({ className }) => (
  <div className={cn('h-px bg-separator', className)} />
);

interface SettingsRowProps {
  icon?: React.ReactNode;
  title: React.ReactNode;
  titleId?: string;
  badge?: React.ReactNode;
  description?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
  align?: 'center' | 'start';
  controlLayout?: 'inline' | 'stack-on-mobile';
}

/**
 * Standard preference row (`min-h-14 gap-4 px-3.5 py-2.5`) with 13px title,
 * 12px secondary description, and right-aligned control slot.
 * Use `controlLayout="stack-on-mobile"` for wide or multi-button controls so
 * descriptions retain full width on narrow viewports.
 */
export const SettingsRow: React.FC<SettingsRowProps> = ({
  icon,
  title,
  titleId,
  badge,
  description,
  children,
  className,
  align = 'center',
  controlLayout = 'inline',
}) => {
  const stackOnMobile = controlLayout === 'stack-on-mobile';
  return (
    <div
      className={cn(
        'flex min-h-14 px-3.5 py-2.5',
        stackOnMobile
          ? cn(
              'flex-col items-stretch gap-3 sm:flex-row sm:justify-between sm:gap-4',
              align === 'start' ? 'sm:items-start' : 'sm:items-center',
            )
          : cn('justify-between gap-4', align === 'start' ? 'items-start' : 'items-center'),
        className,
      )}
    >
      <div
        className={cn(
          'flex min-w-0 flex-1 gap-3',
          align === 'start' ? 'items-start' : 'items-center',
        )}
      >
        {icon && (
          <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-tertiary [&_svg]:size-4">
            {icon}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span id={titleId} className="text-label font-medium text-foreground">
              {title}
            </span>
            {badge}
          </div>
          {description && (
            <p className="mt-px text-label-sm leading-[18px] text-secondary">{description}</p>
          )}
        </div>
      </div>
      {children && (
        <div
          className={cn(
            'flex shrink-0 items-center gap-2',
            stackOnMobile && icon && 'pl-7 sm:pl-0',
          )}
        >
          {children}
        </div>
      )}
    </div>
  );
};

type SettingsNoticeTone = 'neutral' | 'warning' | 'destructive' | 'success';

interface SettingsNoticeProps {
  tone?: SettingsNoticeTone;
  icon?: React.ReactNode;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  role?: string;
  'data-testid'?: string;
  /**
   * Controls whether non-neutral notices expose default ARIA live-region semantics
   * (`destructive` -> `role="alert"` / `aria-live="assertive"`;
   * `success` / `warning` -> `role="status"` / `aria-live="polite"`).
   * Pass `false` for static notices rendered on initial mount.
   */
  live?: boolean;
}

const NOTICE_SURFACE_CLASSES: Record<SettingsNoticeTone, string> = {
  neutral: 'bg-sunken text-secondary shadow-elev-0',
  // Body copy stays on `foreground`: status hues on their own tint land at
  // 2.4–4.3:1, so only the leading icon keeps the hue.
  warning: 'bg-warning-tint text-foreground',
  destructive: 'bg-destructive-tint text-foreground',
  success: 'bg-success-tint text-foreground',
};

const NOTICE_ICON_CLASSES: Record<SettingsNoticeTone, string> = {
  neutral: 'text-tertiary',
  warning: 'text-warning',
  destructive: 'text-destructive',
  success: 'text-status-green',
};

/** Subtle desktop-toned inline notice banner without heavy borders. */
export const SettingsNotice: React.FC<SettingsNoticeProps> = ({
  tone = 'neutral',
  icon,
  action,
  children,
  className,
  role,
  'data-testid': testId,
  live,
}) => {
  const isLive = live ?? tone !== 'neutral';
  const defaultRole =
    isLive && tone === 'destructive'
      ? 'alert'
      : isLive && (tone === 'success' || tone === 'warning')
        ? 'status'
        : undefined;
  const resolvedRole = role ?? defaultRole;
  const ariaLive: 'assertive' | 'polite' | undefined =
    live === false
      ? undefined
      : resolvedRole === 'alert'
        ? 'assertive'
        : resolvedRole === 'status'
          ? 'polite'
          : undefined;

  return (
    <div
      data-testid={testId}
      role={resolvedRole}
      aria-live={ariaLive}
      className={cn(
        'flex rounded-lg px-3.5 py-2.5 text-label-sm leading-[18px]',
        action
          ? 'flex-col gap-3 sm:flex-row sm:items-center sm:justify-between'
          : 'items-start gap-2.5',
        NOTICE_SURFACE_CLASSES[tone],
        className,
      )}
    >
      {action ? (
        <>
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            {icon && (
              <span className={cn('mt-0.5 shrink-0 [&_svg]:size-4', NOTICE_ICON_CLASSES[tone])}>
                {icon}
              </span>
            )}
            <div className="min-w-0 flex-1">{children}</div>
          </div>
          <div className="shrink-0 pl-6.5 sm:pl-0">{action}</div>
        </>
      ) : (
        <>
          {icon && (
            <span className={cn('mt-0.5 shrink-0 [&_svg]:size-4', NOTICE_ICON_CLASSES[tone])}>
              {icon}
            </span>
          )}
          <div className="min-w-0 flex-1">{children}</div>
        </>
      )}
    </div>
  );
};

interface SettingsDisclosureProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  icon?: React.ReactNode;
  children: React.ReactNode;
  defaultOpen?: boolean;
  className?: string;
  contentClassName?: string;
  value?: string;
}

/**
 * Reusable collapsible disclosure built on Radix Accordion.
 * Collapsed by default; keyboard-accessible with `aria-expanded`.
 */
export const SettingsDisclosure: React.FC<SettingsDisclosureProps> = ({
  title,
  description,
  icon,
  children,
  defaultOpen = false,
  className,
  contentClassName,
  value = 'disclosure',
}) => (
  <SettingsCard className={className}>
    <Accordion type="single" collapsible defaultValue={defaultOpen ? value : undefined}>
      <AccordionItem value={value} className="border-b-0">
        <AccordionTrigger className="px-3.5 py-2.5 text-label font-medium text-foreground hover:bg-fill-hover hover:text-foreground">
          <span className="flex min-w-0 flex-1 items-center gap-2.5 text-left">
            {icon && (
              <span className="flex size-4 shrink-0 items-center justify-center text-tertiary [&_svg]:size-4">
                {icon}
              </span>
            )}
            <span className="min-w-0 flex-1">
              <span className="block truncate">{title}</span>
              {description && (
                <span className="mt-px block text-label-sm font-normal text-secondary">
                  {description}
                </span>
              )}
            </span>
          </span>
        </AccordionTrigger>
        <AccordionContent
          className={cn(
            'border-t border-subtle px-3.5 py-3 text-label-sm text-secondary',
            contentClassName,
          )}
        >
          {children}
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  </SettingsCard>
);

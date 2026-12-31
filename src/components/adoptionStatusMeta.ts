import { Ban, Bookmark, CheckCircle2, Clock, FlaskConical, type LucideIcon } from 'lucide-react';
import type { AdoptionStatus } from '../types';

export interface AdoptionStatusMeta {
  Icon: LucideIcon;
  pillClass: string;
  pillClassName: string;
  dotClassName: string;
  menuItemClass: string;
}

export const ADOPTION_STATUS_META: Record<AdoptionStatus, AdoptionStatusMeta> = {
  inbox: {
    Icon: Clock,
    pillClass: 'border-subtle bg-sunken text-secondary hover:bg-fill-hover hover:text-foreground',
    pillClassName:
      'border-subtle bg-sunken text-secondary hover:bg-fill-hover hover:text-foreground',
    dotClassName: 'bg-slate-400 dark:bg-slate-500',
    menuItemClass: 'text-secondary hover:bg-fill-hover hover:text-foreground',
  },
  evaluating: {
    Icon: FlaskConical,
    pillClass:
      'border-sky-300/70 bg-sky-50 text-sky-700 hover:bg-sky-100/80 dark:border-sky-500/40 dark:bg-sky-950/50 dark:text-sky-300 dark:hover:bg-sky-950/80',
    pillClassName:
      'border-sky-300/70 bg-sky-50 text-sky-700 hover:bg-sky-100/80 dark:border-sky-500/40 dark:bg-sky-950/50 dark:text-sky-300 dark:hover:bg-sky-950/80',
    dotClassName: 'bg-sky-500',
    menuItemClass: 'text-secondary hover:bg-fill-hover hover:text-foreground',
  },
  in_use: {
    Icon: CheckCircle2,
    pillClass:
      'border-emerald-300/70 bg-emerald-50 text-emerald-700 hover:bg-emerald-100/80 dark:border-emerald-500/40 dark:bg-emerald-950/50 dark:text-emerald-300 dark:hover:bg-emerald-950/80',
    pillClassName:
      'border-emerald-300/70 bg-emerald-50 text-emerald-700 hover:bg-emerald-100/80 dark:border-emerald-500/40 dark:bg-emerald-950/50 dark:text-emerald-300 dark:hover:bg-emerald-950/80',
    dotClassName: 'bg-emerald-500',
    menuItemClass: 'text-secondary hover:bg-fill-hover hover:text-foreground',
  },
  reference: {
    Icon: Bookmark,
    pillClass:
      'border-amber-300/70 bg-amber-50 text-amber-700 hover:bg-amber-100/80 dark:border-amber-500/40 dark:bg-amber-950/50 dark:text-amber-300 dark:hover:bg-amber-950/80',
    pillClassName:
      'border-amber-300/70 bg-amber-50 text-amber-700 hover:bg-amber-100/80 dark:border-amber-500/40 dark:bg-amber-950/50 dark:text-amber-300 dark:hover:bg-amber-950/80',
    dotClassName: 'bg-amber-500',
    menuItemClass: 'text-secondary hover:bg-fill-hover hover:text-foreground',
  },
  deprecated: {
    Icon: Ban,
    pillClass: 'border-destructive/40 bg-destructive-tint text-destructive hover:bg-destructive/15',
    pillClassName:
      'border-destructive/40 bg-destructive-tint text-destructive hover:bg-destructive/15',
    dotClassName: 'bg-destructive',
    menuItemClass: 'text-destructive hover:bg-destructive-tint',
  },
};

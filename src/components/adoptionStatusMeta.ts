import { Ban, Bookmark, CheckCircle2, Clock, FlaskConical, type LucideIcon } from 'lucide-react';
import type { AdoptionStatus } from '../types';

export interface AdoptionStatusMeta {
  Icon: LucideIcon;
  pillClass: string;
  dotClassName: string;
  menuItemClass: string;
}

export const ADOPTION_STATUS_META: Record<AdoptionStatus, AdoptionStatusMeta> = {
  inbox: {
    Icon: Clock,
    pillClass: 'border-subtle bg-sunken text-secondary hover:bg-fill-hover hover:text-foreground',
    dotClassName: 'bg-muted-foreground',
    menuItemClass: 'text-secondary hover:bg-fill-hover hover:text-foreground',
  },
  evaluating: {
    Icon: FlaskConical,
    pillClass: 'border-accent-text/30 bg-accent-tint text-accent-text hover:bg-accent-tint-strong',
    dotClassName: 'bg-accent-text',
    menuItemClass: 'text-secondary hover:bg-fill-hover hover:text-foreground',
  },
  in_use: {
    Icon: CheckCircle2,
    pillClass: 'border-success/30 bg-success-tint text-success hover:bg-success/20',
    dotClassName: 'bg-success',
    menuItemClass: 'text-secondary hover:bg-fill-hover hover:text-foreground',
  },
  reference: {
    Icon: Bookmark,
    pillClass: 'border-warning/30 bg-warning-tint text-warning hover:bg-warning/20',
    dotClassName: 'bg-warning',
    menuItemClass: 'text-secondary hover:bg-fill-hover hover:text-foreground',
  },
  deprecated: {
    Icon: Ban,
    pillClass: 'border-destructive/40 bg-destructive-tint text-destructive hover:bg-destructive/15',
    dotClassName: 'bg-destructive',
    menuItemClass: 'text-destructive hover:bg-destructive-tint',
  },
};

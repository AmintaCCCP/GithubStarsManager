export interface GistRevisionChangeStatus {
  total: number;
  additions: number;
  deletions: number;
}

export interface GistRevisionSummary {
  version: string;
  committed_at: string;
  url: string;
  user: {
    login: string;
    avatar_url?: string;
    html_url?: string;
  } | null;
  change_status: GistRevisionChangeStatus;
}

export interface GistRevisionFile {
  filename: string;
  type: string | null;
  language: string | null;
  raw_url?: string;
  size: number;
  truncated?: boolean;
  content?: string;
}

export interface GistRevisionSnapshot {
  id: string;
  version: string;
  description: string | null;
  updated_at: string;
  files: Record<string, GistRevisionFile>;
}

export interface GistTagSummary {
  tag: string;
  count: number;
  pinned: boolean;
}

export interface GistLanguageSummary {
  language: string;
  count: number;
}

export type GistBulkActionType = 'delete' | 'unstar' | 'tag' | 'export';

export interface GistBulkOperationProgress {
  action: GistBulkActionType;
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
  skipped: number;
  cancelled: boolean;
  currentGistTitle?: string;
}

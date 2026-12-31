export type SkillSyncStatus =
  'local_only' | 'remote_only' | 'synced' | 'update_available' | 'local_modified';

export type SkillAssetKind =
  'skill_md' | 'claude_skill' | 'agents_md' | 'cursorrules' | 'claude_md' | 'mcp_json';

export interface SkillFileEntry {
  path: string;
  relativePath: string;
  sha?: string;
  size?: number;
  content?: string;
}

export interface LocalDiscoveredSkill {
  id: string;
  name: string;
  slug: string;
  description: string;
  rootId: string;
  rootLabel: string;
  rootDir?: string;
  dirPath: string;
  entryFilePath: string;
  entryFileName: string;
  contentHash: string;
  content?: string;
  isManaged: boolean;
  isReadOnly?: boolean;
  enabled?: boolean;
  disabledId?: string;
  disabledAt?: string;
  originalDir?: string;
  files: string[];
  meta?: {
    source_repo?: string;
    source_path?: string;
    remote_sha?: string;
    content_hash?: string;
    installed_at?: string;
  } | null;
  updatedAt: string;
}

export interface RemoteDiscoveredSkill {
  id: string;
  name: string;
  slug: string;
  description: string;
  repoFullName: string;
  repoHtmlUrl: string;
  defaultBranch: string;
  commitSha: string;
  kind: SkillAssetKind;
  rootPath: string;
  entryPath: string;
  files: SkillFileEntry[];
  stargazersCount?: number;
}

export interface SkillAiAnalysis {
  skillId: string;
  description: string;
  tags: string[];
  language: string;
  analyzedAt: string;
  contentHash?: string;
  promptVersion?: string;
}

export interface UnifiedSkillItem {
  id: string;
  name: string;
  slug: string;
  description: string;
  status: SkillSyncStatus;
  local?: LocalDiscoveredSkill;
  remote?: RemoteDiscoveredSkill;
  aiAnalysis?: SkillAiAnalysis;
  sourceRepo?: string;
  sourcePath?: string;
}

export interface SkillDiffLine {
  type: 'context' | 'add' | 'remove';
  text: string;
}

export interface SkillFilterCriteria {
  status: 'all' | SkillSyncStatus;
  tag: string | null;
  query: string;
}

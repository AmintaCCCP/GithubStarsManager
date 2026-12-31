export type SkillSyncStatus =
  'local_only' | 'remote_only' | 'synced' | 'update_available' | 'local_modified';

export type SkillAssetKind =
  'skill_md' | 'claude_skill' | 'agents_md' | 'cursorrules' | 'claude_md' | 'mcp_json';

export type SkillDescriptionMode = 'original' | 'translated' | 'ai';

export type SkillProbeStatus = 'idle' | 'running' | 'paused';

export interface SkillProbeProgress {
  completed: number;
  total: number;
  skipped: number;
  discovered: number;
  repoFullName: string;
  status: 'running' | 'paused' | 'stopped';
}

export interface SkillFileEntry {
  path: string;
  relativePath: string;
  sha?: string;
  size?: number;
  content?: string;
  tooLarge?: boolean;
}

export interface LocalSkillInstance {
  id: string;
  rootId: string;
  rootLabel: string;
  rootDir?: string;
  dirPath: string;
  entryFilePath: string;
  entryFileName: string;
  enabled: boolean;
  isManaged: boolean;
  isReadOnly?: boolean;
  isSymlink?: boolean;
  canonicalPath?: string;
  disabledId?: string;
  disabledAt?: string;
  originalDir?: string;
  contentHash: string;
  updatedAt: string;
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
  isSymlink?: boolean;
  canonicalPath?: string;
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
  originalDescription?: string;
  status: SkillSyncStatus;
  local?: LocalDiscoveredSkill;
  localInstances?: LocalSkillInstance[];
  remote?: RemoteDiscoveredSkill;
  remoteSources?: RemoteDiscoveredSkill[];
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

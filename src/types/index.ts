import type { ThemePresetId } from '../constants/themePresets';
import type { AppLanguage } from '../i18n/languages';

import type { RepositoryCardFields } from './repositoryCardFields';
export type { RepositoryCardFieldId, RepositoryCardFields } from './repositoryCardFields';
import type { RepositoryCardActionPreference } from './repositoryCardActions';
export type {
  BuiltinRepositoryCardActionId,
  RepositoryCardActionId,
  RepositoryCardActionPreference,
} from './repositoryCardActions';
export { isPluginActionId, makePluginActionId, parsePluginActionId } from './repositoryCardActions';
import type { RepositoryChatSettings } from './repositoryChat';
export type { RepositoryChatSettings } from './repositoryChat';
import type { AICacheSettings } from './aiCache';
export type { AICachePolicy, AICacheSettings } from './aiCache';
export {
  DEFAULT_AI_CACHE_SETTINGS,
  AI_CACHE_RETENTION_OPTIONS,
  snapAICacheRetentionDays,
} from './aiCache';
import type { ThemeTokens } from './themeTokens';
export type { ThemeTokens } from './themeTokens';

/** 显示模式偏好：system = 跟随操作系统深浅设置 */
export type ThemeMode = 'light' | 'dark' | 'system';
import type { TrendingSnapshot } from './trendingSnapshot';
export type { TrendingSnapshot } from './trendingSnapshot';
export type {
  RepositoryHealthEnrichment,
  RepositoryHealthFact,
  RepositoryHealthFactId,
  RepositoryHealthFactKind,
  RepositoryHealthFactSource,
  RepositoryHealthGroup,
  RepositoryHealthGroupView,
  RepositoryHealthSignal,
  RepositoryHealthSignalId,
  RepositoryHealthSnapshot,
} from './health';

export type AdoptionStatus = 'inbox' | 'evaluating' | 'in_use' | 'reference' | 'deprecated';

export const ADOPTION_STATUSES: readonly AdoptionStatus[] = [
  'inbox',
  'evaluating',
  'in_use',
  'reference',
  'deprecated',
];

export interface Repository {
  id: number;
  name: string;
  full_name: string;
  description: string | null;
  html_url: string;
  stargazers_count: number;
  forks_count: number;
  forks: number;
  language: string | null;
  created_at: string;
  updated_at: string;
  pushed_at: string;
  starred_at?: string;
  owner: {
    login: string;
    avatar_url: string;
  };
  topics: string[];
  /**
   * GitHub 原生状态字段。`/user/starred` 原始响应本就包含这些字段，
   * 这里把它们纳入类型以便 Repository Health 与筛选复用。
   *
   * 后端不持久化这些字段，因此 `src/utils/repositoryMerge.ts` 把它们同时列入
   * `CLIENT_ONLY_REPOSITORY_FIELDS`（不参与后端同步指纹，避免 Issue #304 的哈希抖动）
   * 与 `LOCAL_REPOSITORY_FIELDS`（拉取时保留本地值，不被后端响应清空）。
   */
  archived?: boolean;
  disabled?: boolean;
  fork?: boolean;
  is_template?: boolean;
  open_issues_count?: number;
  default_branch?: string;
  ai_summary?: string;
  ai_tags?: string[];
  ai_platforms?: string[];
  analyzed_at?: string;
  analysis_failed?: boolean;
  analysis_error?: string;
  subscribed_to_releases?: boolean;
  custom_description?: string;
  custom_alias?: string;
  custom_notes?: string;
  custom_tags?: string[];
  custom_category?: string;
  category_locked?: boolean;
  /** 描述显示偏好：follow=跟随列表页"显示内容"开关（默认），ai=固定显示AI总结，original=固定显示原始描述 */
  description_display?: 'follow' | 'ai' | 'original';
  /** 标签显示偏好：follow=跟随列表页"显示内容"开关（默认），ai=固定显示AI标签，topics=固定显示Topics */
  tags_display?: 'follow' | 'ai' | 'topics';
  last_edited?: string;
  vector_indexed_at?: string; // ISO timestamp of last successful vector indexing
  /** 索引身份（存储后端 + embedding 模型/维度），用于配置切换后触发增量重索引。 */
  vector_indexed_identity?: string;
  /** 上次向量索引时采用的 license（SPDX id / null）。增量谓词据此判断 license 是否变化以触发重索引。 */
  vector_indexed_license?: string | null;
  /** 按向量索引身份（存储后端 + 端点 + 模型/维度）隔离的增量索引记录，避免切换配置或重建失败时互相覆盖。 */
  vector_index_states?: Record<string, RepositoryVectorIndexState>;
  last_release_fetch_time?: string; // ISO timestamp, for incremental sync
  has_fetched_releases?: boolean; // whether this repo has been synced for releases
  /** SPDX id（如 'MIT'、'Apache-2.0'）；无许可证/未识别为 null。AI/搜索/过滤均以此为准。 */
  license?: string | null;
  /** 本地星标状态：active=正常星标（默认），missing_remote=远端失联墓碑，local_archived_unstarred=取消星标后保留的本地归档 */
  star_status?: 'active' | 'missing_remote' | 'local_archived_unstarred';
  /** 转为墓碑或本地归档的时间（ISO 字符串） */
  tombstoned_at?: string | null;
  /** 墓碑化原因：remote_missing=远端消失/404/转私，manual_unstar=手动批量清理取消星标 */
  tombstone_reason?: 'remote_missing' | 'manual_unstar' | null;
  /** 个人采纳生命周期阶段：未设置时界面默认视为 inbox（待评估） */
  adoption_status?: AdoptionStatus;
  /** 最近一次采纳状态更新时间（ISO 字符串） */
  adoption_updated_at?: string;
  /** 星标时的基线版本（可自动推导或手动校准） */
  starred_version?: string | null;
  /** 采纳笔记对应的版本快照标识 */
  adoption_note_version?: string | null;
}

export interface ReleaseAsset {
  id: number;
  name: string;
  size: number;
  download_count: number;
  browser_download_url: string;
  content_type: string;
  created_at: string;
  updated_at: string;
  digest?: string | null;
}

export interface Release {
  id: number;
  tag_name: string;
  name: string | null;
  body: string | null;
  published_at: string;
  html_url: string;
  assets: ReleaseAsset[];
  zipball_url?: string;
  tarball_url?: string;
  prerelease?: boolean;
  repository: {
    id: number;
    full_name: string;
    name: string;
  };
  /** IDs of assets added or changed during the latest refresh. */
  updated_asset_ids?: number[];
  is_read?: boolean;
}

export type ReleaseSourceId =
  'starred-release-subscription' | 'watch-custom-release' | 'custom-release';

export interface CustomReleaseRepository {
  id: number;
  name: string;
  full_name: string;
  html_url: string;
  owner: {
    login: string;
    avatar_url: string;
  };
  has_fetched_releases?: boolean;
  last_release_fetch_time?: string;
  source_added_at?: string;
  release_hidden?: boolean;
}

export interface ReleaseSourceSettings {
  enabledSourceIds: ReleaseSourceId[];
  watchCustomReleaseRepos: CustomReleaseRepository[];
  customReleaseRepos: CustomReleaseRepository[];
}

export const defaultReleaseSourceSettings: ReleaseSourceSettings = {
  enabledSourceIds: ['starred-release-subscription'],
  watchCustomReleaseRepos: [],
  customReleaseRepos: [],
};

// Fork types
export interface GitHubOrganization {
  id: number;
  login: string;
  avatar_url: string;
  description: string | null;
  html_url: string;
}

export interface ForkRepo {
  id: number;
  name: string;
  fork: boolean;
  full_name: string;
  description: string | null;
  html_url: string;
  stargazers_count: number;
  forks_count: number;
  forks: number;
  language: string | null;
  created_at: string;
  updated_at: string;
  pushed_at: string;
  default_branch: string;
  archived?: boolean;
  owner: {
    login: string;
    avatar_url: string;
  };
  source: {
    id: number;
    full_name: string;
    name: string;
    description: string | null;
    html_url: string;
    stargazers_count: number;
    forks_count: number;
    updated_at: string;
    default_branch?: string;
    archived?: boolean;
    owner: {
      login: string;
      avatar_url: string;
    };
  };
  parent?: {
    id: number;
    full_name: string;
    name: string;
    html_url: string;
    default_branch?: string;
    archived?: boolean;
  };
  has_unread?: boolean;
  upstream_updated_at?: string; // last time we checked/fetched upstream updates
}

export type ForkSyncStatus =
  | 'behind'
  | 'diverged'
  | 'ahead'
  | 'identical'
  | 'detached'
  | 'upstream_missing'
  | 'check_failed'
  | 'unchecked';

export interface ForkSyncRiskSignals {
  totalChangedFiles: number;
  removedFilesCount: number;
  removedFilesRatio: number;
  highDeletionRisk: boolean;
  workflowFilesChanged: boolean;
  changedWorkflowPaths: string[];
  hasActiveWorkflows: boolean;
  forkArchived: boolean;
  parentArchived: boolean;
  hasAnyRisk: boolean;
}

export interface ForkSyncCommitPreview {
  sha: string;
  shortSha: string;
  message: string;
  author?: string;
  date?: string;
  htmlUrl?: string;
}

export interface ForkSyncFilePreview {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  isWorkflow?: boolean;
}

export interface ForkSyncDiffPreview {
  commits: ForkSyncCommitPreview[];
  totalCommits: number;
  commitsTruncated: boolean;
  files: ForkSyncFilePreview[];
  totalFiles: number;
  filesTruncated: boolean;
}

export interface ForkSyncCheckResult {
  status: ForkSyncStatus;
  behindBy: number;
  aheadBy: number;
  compareUrl?: string;
  parentFullName?: string;
  parentHtmlUrl?: string;
  parentDefaultBranch?: string;
  parentArchived?: boolean;
  riskSignals: ForkSyncRiskSignals;
  diffPreview?: ForkSyncDiffPreview;
  errorReason?: string;
}

export type ForkMonitorIntervalMinutes = 30 | 60 | 180 | 360;

export interface ForkMonitorQuietHours {
  enabled: boolean;
  start: string;
  end: string;
}

export interface ForkMonitorConfig {
  enabled: boolean;
  intervalMinutes: ForkMonitorIntervalMinutes;
  desktopNotificationEnabled: boolean;
  aggregateSummary: boolean;
  quietHours: ForkMonitorQuietHours;
}

export interface ForkMonitorSummary {
  checkedAt: string;
  checkedCount: number;
  behindCount: number;
  divergedCount: number;
  failedCount: number;
  newlyDetectedRepos: string[];
  rateLimited?: boolean;
  error?: string;
}

export interface ForkMonitorStorageSnapshot {
  config: ForkMonitorConfig;
  lastSummary: ForkMonitorSummary | null;
}

export type ForkBatchSyncItemStatus =
  'pending' | 'syncing' | 'updated' | 'up_to_date' | 'conflict' | 'failed' | 'cancelled';

export interface ForkBatchSyncItemResult {
  forkId: number;
  fullName: string;
  branch: string;
  status: ForkBatchSyncItemStatus;
  error?: string;
}

export interface ForkBatchSyncTarget {
  forkId: number;
  branch: string;
}

export type UpstreamContributionPrState = 'OPEN' | 'MERGED' | 'CLOSED';

export type UpstreamContributionPrReviewDecision =
  'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;

export type UpstreamContributionPrCiStatus =
  'SUCCESS' | 'FAILURE' | 'PENDING' | 'ERROR' | 'EXPECTED' | null;

export interface UpstreamContributionPr {
  number: number;
  title: string;
  url: string;
  state: UpstreamContributionPrState;
  isDraft?: boolean;
  reviewDecision: UpstreamContributionPrReviewDecision;
  ciStatus: UpstreamContributionPrCiStatus;
  headRefName: string;
  baseRefName: string;
  headRepoFullName: string;
  baseRepoFullName: string;
  mergedAt: string | null;
  updatedAt: string;
  headBranchExists?: boolean;
  branchCleaned?: boolean;
}

export type UpstreamContributionPrMap = Record<number, UpstreamContributionPr[]>;

export interface WorkflowDefinition {
  id: number;
  name: string;
  path: string; // workflow file path, e.g. ".github/workflows/ci.yml"
  /** GitHub workflow state: "active" | "disabled" | "disabled_fork" | "disabled_manually" | "disabled_inactivity" | "deleted" | string */
  state: string;
  created_at: string;
  updated_at: string;
  url: string;
  html_url: string;
  badge_url: string;
}

export interface GitHubUser {
  id: number;
  login: string;
  name: string;
  avatar_url: string;
  email: string | null;
}

export interface GistFile {
  filename: string;
  type: string | null;
  language: string | null;
  raw_url?: string;
  size: number;
  truncated?: boolean;
  content?: string;
}

export type GistStorageScope = 'local' | 'github';

export interface GistFolder {
  id: string;
  name: string;
  parentId: string | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface Gist {
  id: string;
  description: string | null;
  public: boolean;
  html_url: string;
  created_at: string;
  updated_at: string;
  comments: number;
  owner: {
    login: string;
    avatar_url: string;
    html_url?: string;
  } | null;
  files: Record<string, GistFile>;
  starred?: boolean;
  ai_summary?: string;
  analyzed_at?: string;
  analysis_failed?: boolean;
  analysis_error?: string;
  last_edited?: string;
  storageScope?: GistStorageScope;
  folderId?: string | null;
  localUpdatedAt?: string;
}

export type GistCategoryId = 'all' | 'local' | 'starred' | 'mine';

export interface GistSearchFilters {
  query: string;
  sortBy: 'updated' | 'created' | 'name' | 'files';
  sortOrder: 'desc' | 'asc';
  isAnalyzed?: boolean;
}

export type AIApiType =
  'openai' | 'openai-responses' | 'claude' | 'gemini' | 'deepseek' | 'mimo' | 'openai-compatible';

// Embedding 提供商类型
export type EmbeddingApiType =
  'openai' | 'openai-compatible' | 'gemini' | 'cohere' | 'ollama' | 'siliconflow';

// Embedding 配置（结构与 AIConfig/WebDAVConfig 平行）
export interface EmbeddingConfig {
  id: string;
  name: string;
  apiType: EmbeddingApiType;
  baseUrl: string;
  apiKey: string;
  model: string;
  dimensions: number;
  isActive: boolean;
  apiKeyStatus?: SecretStatus;
}

// 索引内容模式
export type VectorIndexMode = 'description' | 'readme';

// 向量存储后端类型
export type VectorStorageBackend = 'local' | 'cloudflare';

// Embedding 提供方类型
export type EmbeddingProviderType = 'builtin-onnx' | 'external-api';

// 向量搜索整体配置（持久化 + 同步，不含运行时状态）
export interface VectorSearchConfig {
  enabled: boolean;
  /** 向量存储后端：老配置存在非空 workerUrl 时默认 cloudflare，其余默认 local */
  storageBackend?: VectorStorageBackend;
  /** Embedding 提供方：内置 ONNX 按需模型 或 外部 Embedding API / Ollama */
  embeddingProvider?: EmbeddingProviderType;
  /** 内置 ONNX Embedding 模型预设 ID（默认 bge-small-zh-v1.5） */
  builtinModelId?: string;
  /** 内置模型下载镜像基地址（空字符串表示官方 Hugging Face，支持 hf-mirror.com 或自定义地址） */
  modelDownloadMirror?: string;
  /** 是否启用本地 ONNX Cross-Encoder 精排（默认 false） */
  rerankEnabled?: boolean;
  /** 内置 ONNX Rerank 模型预设 ID（默认 ms-marco-MiniLM-L-6-v2） */
  rerankModelId?: string;
  workerUrl: string;
  authToken: string;
  embeddingConfigId: string;
  indexMode: VectorIndexMode;
  readmeMaxChars: number; // README 截取字符数，默认 6000
  // 索引批次参数（可选，有默认值）：批大小与并发数，用于适配上游限流
  batchSize?: number; // 每个 embedding 请求包含的仓库数，默认 32
  embedConcurrency?: number; // 同时发送的 embedding 批次数，默认 3（1-8 可配）
  // 搜索参数（可选，有默认值）
  searchThreshold?: number; // 相似度阈值，默认 0.35
  searchTopK?: number; // 返回结果数，默认 30
  enableHyDE?: boolean; // 是否启用 HyDE 查询预处理，默认 true
  enableReranking?: boolean; // 是否启用 LLM 语义重排序，默认 true
  // 嵌入文本格式版本，buildEmbeddingText 格式变化时递增
  embeddingFormatVersion?: number;
}

export interface RepositoryVectorIndexState {
  indexedAt: string;
  license?: string | null;
  formatVersion?: number;
}

export interface VectorSearchStatus {
  connected: boolean;
  vectorCount: number;
  dimensions: number;
  lastSyncAt?: string;
  error?: string;
  /** 当前状态对应的存储后端 */
  backend?: VectorStorageBackend;
  /** 本地存储引擎类型 */
  engine?: 'sqlite' | 'indexeddb' | 'cloudflare';
  /** 本地存储占用字节数 */
  storageBytes?: number;
  /** 本地 SQLite 文件路径（桌面端） */
  dbPath?: string;
  /** 已建索引所用的模型标识 */
  modelId?: string;
}

export interface VectorIndexingState {
  isIndexing: boolean;
  phase: 'readme' | 'embedding' | 'uploading' | null;
  phaseDone: number;
  phaseTotal: number;
  /** 后台建库是否正在为前台语义搜索暂停让路 */
  pausedForQuery?: boolean;
  /** 当前正在建库的存储后端 */
  activeBackend?: VectorStorageBackend;
  result: { indexed: number; skipped: number; errors: number; error?: string } | null;
}

/** MCP data/capability domains controlling which toolsets are exposed to external AI clients. */
export type McpToolDomain = 'repos' | 'releases' | 'snippets' | 'localWorkspace' | 'curationWrite';

/** Write approval policy for controlled local curation MCP tools. */
export type McpWriteApprovalPolicy = 'disabled' | 'confirm' | 'safe_auto';

/** Write approval policies supported by the self-hosted backend MCP server (no interactive approval queue). */
export type BackendMcpWriteApprovalPolicy = 'disabled' | 'safe_auto';

export interface McpToolDomainConfig {
  repos: boolean;
  releases: boolean;
  snippets: boolean;
  localWorkspace: boolean;
  curationWrite: boolean;
}

export interface McpCurationDiffField {
  field: string;
  before: unknown;
  after: unknown;
}

export interface McpPendingApprovalItem {
  id: string;
  tool: 'gsm_update_repo_curation' | 'gsm_save_local_snippet';
  targetId: string;
  targetLabel: string;
  summary: string;
  diff: McpCurationDiffField[];
  createdAt: string;
  expiresAt?: string;
}

export interface McpCurationHistoryItem {
  id: string;
  tool: 'gsm_update_repo_curation' | 'gsm_save_local_snippet';
  targetId: string;
  targetLabel: string;
  summary: string;
  diff: McpCurationDiffField[];
  appliedAt: string;
  undone?: boolean;
}

/** Local (Electron) / client-side MCP service preferences. Server is source of truth when backend is on. */
export interface McpServiceConfig {
  enabled: boolean;
  /** Local bind host for Electron standalone MCP (default 127.0.0.1) */
  host: string;
  /** Local bind port for Electron standalone MCP (default 3927) */
  port: number;
  /** Plaintext MCP bearer token — viewable anytime; regenerate via reset */
  token: string;
  /** Redact sensitive tokens, credentials, and emails in MCP tool responses and bridge logs (default true) */
  redactSensitive?: boolean;
  /** Modular domain switches (default: read-only domains enabled, curationWrite disabled) */
  domains?: McpToolDomainConfig;
  /** Write approval policy (default: 'disabled') */
  writePolicy?: McpWriteApprovalPolicy;
}

export type SimilarViewStatus = 'loading' | 'ready' | 'error';

// 相似仓库视图状态：进入"查找相似仓库"后保存当前上下文，重置时恢复
export interface SimilarViewState {
  active: boolean;
  /** 视图阶段：loading=查找中，ready=结果就绪（缺省兼容历史结构），error=查找失败 */
  status?: SimilarViewStatus;
  /** 本次查找请求标识，用于防竞态并忽略过期回调 */
  requestId?: string;
  /** 锚点仓库快照，用于失败态直接重试 */
  anchorRepo?: Repository;
  anchorRepoFullName: string; // 当前锚点仓库 full_name（横幅展示）
  anchorRepoName: string; // 锚点仓库名
  similarResults: Repository[]; // 相似结果，渲染用
  /** 查找失败时的错误信息 */
  error?: string | null;
  originalSearchResults: Repository[]; // 进入前的 searchResults 快照，重置恢复用
  originalSearchFilters: SearchFilters; // 进入前的 searchFilters 快照，重置恢复用
}
export type AIReasoningEffort = 'none' | 'low' | 'medium' | 'high' | 'xhigh';
export type MiMoPlan = 'api' | 'token-plan';

/** README 文档翻译使用的引擎：微软 Edge 翻译（免费）、Google 翻译（免费）或用户配置的 AI。 */
export type TranslationEngine = 'microsoft' | 'google' | 'ai';

export type SecretStatus = 'ok' | 'empty' | 'decrypt_failed';

export interface AIConfig {
  id: string;
  name: string;
  apiType?: AIApiType; // API 格式/兼容协议（默认 openai）
  baseUrl: string;
  apiKey: string;
  model: string;
  isActive: boolean;
  customPrompt?: string; // 自定义提示词
  useCustomPrompt?: boolean; // 是否使用自定义提示词
  concurrency?: number; // AI分析并发数，默认为1
  requestsPerMinute?: number; // 每分钟 AI 请求数上限（供批量分析的共享限流器使用），0/缺省=不限制
  reasoningEffort?: AIReasoningEffort; // OpenAI GPT-5/Responses 可选 reasoning 强度
  /** 问答内部 JSON 步骤（理解/规划/gate）是否关闭思考；默认 true，不暴露 UI。仅对有请求级关闭开关的供应商生效：OpenAI gpt-5.1+ 发送 reasoning.effort:'none'，DeepSeek/MiMo 发送 thinking:'disabled'；其余供应商无关闭参数，保持原有请求形态（Claude 默认不开启思考；Gemini 2.5 默认开启且当前请求不发送 thinkingConfig）。 */
  disableThinkingForInternalSteps?: boolean;
  mimoPlan?: MiMoPlan; // MiMo 渠道：api（按量付费）或 token-plan（订阅制）
  supportsToolCalls?: boolean; // 端点/模型支持 OpenAI 风格 function calling（仓库问答工具循环用，默认关闭）
  apiKeyStatus?: SecretStatus;
}

export interface WebDAVConfig {
  id: string;
  name: string;
  url: string;
  username: string;
  password: string;
  path: string;
  isActive: boolean;
  /** 部分服务（如 CSTCloud 数据胶囊）按 User-Agent 校验客户端，空值保持默认行为 */
  customUserAgent?: string;
  passwordStatus?: SecretStatus;
}

export type GistSyncModuleKey = 'settings' | 'annotations' | 'aiAnalysis';

export interface GistSyncModuleMeta {
  gistId: string | null;
  hash: string | null;
  updatedAt: string | null;
  lastSyncedAt: string | null;
  fileNames: string[];
  encrypted: boolean;
  compressed: boolean;
  itemCount: number;
}

/**
 * Secret Gist 多模块零配置云端同步持久化元数据（不含明文加密口令）。
 */
export interface GistSyncConfig {
  manifestGistId: string | null;
  ownerLogin: string | null;
  requiresInitialPull: boolean;
  encryptionEnabled: boolean;
  lastSyncedAt: string | null;
  lastManifestUpdatedAt: string | null;
  modules: Record<GistSyncModuleKey, GistSyncModuleMeta>;
}

export type ProxyType = 'http' | 'socks5';

/** GitHub/Release 数据面请求出口偏好；仅影响本设备，不参与后端/autoSync 同步。 */
export type RouteMode = 'auto' | 'backend' | 'browser';

export interface ProxyConfig {
  enabled: boolean;
  type: ProxyType;
  host: string;
  port: number;
  username?: string;
  password?: string;
}

export interface RpcDownloadConfig {
  enabled: boolean;
  host: string;
  port: number;
  secret?: string;
}

export interface SearchFilters {
  query: string;
  tags: string[];
  languages: string[];
  platforms: string[]; // 新增：平台过滤
  sortBy: 'stars' | 'updated' | 'name' | 'starred' | 'created';
  sortOrder: 'desc' | 'asc';
  minStars?: number;
  maxStars?: number;
  isAnalyzed?: boolean; // 新增：是否已AI分析
  isSubscribed?: boolean; // 新增：是否订阅Release
  isEdited?: boolean; // 新增：是否已编辑
  isCategoryLocked?: boolean; // 新增：分类是否已锁定
  analysisFailed?: boolean; // 新增：分析是否失败
  /** SPDX id 过滤；过滤面板可采用 `NO_LICENSE_SENTINEL` 表示「无/未声明 license」。 */
  licenses: string[]; // 新增：开源许可过滤
  /** 个人采纳状态过滤（仅依赖 Repository 标量字段，不引入 Release[]） */
  adoptionStatuses?: AdoptionStatus[];
  /**
   * Repository Health 客观事实施加的筛选（见 `src/utils/repositoryHealth.ts`）。
   * 仅使用本地已存在的 `Repository` 字段，不触发额外网络请求；
   * 依赖 Release 的事实（是否有 Release、最新版本）由 Health 面板与 MCP/AI 复用，
   * 不进列表筛选——列表筛选器拿不到 Release 数组，硬塞会产生全量重渲染。
   */
  healthArchived?: boolean;
  healthRecentActivity?: boolean;
  healthHasLicense?: boolean;
}

export type CategoryMatchMode = 'legacy' | 'effective';

export interface Category {
  id: string;
  name: string;
  icon: string;
  keywords: string[];
  isCustom?: boolean;
  isHidden?: boolean;
}

export interface AssetFilter {
  id: string;
  name: string;
  keywords: string[];
  /**
   * 黑名单关键词：资产文件名命中任一关键词时，即使命中 keywords 也不匹配。
   * 用于在同平台过滤器内剔除安装包等噪声（如 "setup"、"installer"）。
   */
  excludeKeywords?: string[];
  /**
   * 始终包含的仓库（Repository.full_name）：该过滤器启用时，这些仓库的 Release
   * 无需命中关键词也会出现在筛选结果中（用于 Release 不含过滤器关键词的仓库，
   * 如仅发布 zip 或源码归档的项目）；未选过滤器时列表不受影响，也不影响订阅。
   */
  includeRepos?: string[];
  /**
   * 始终排除的仓库（Repository.full_name）：仅作用于所属过滤器。该过滤器启用时，
   * 这些仓库的 Release 不通过本过滤器（优先于本过滤器的关键词与 includeRepos），
   * 但不会否决其它已启用过滤器的命中。不复用 #405 遗留的 `excludeRepos` 键，
   * 避免历史数据被重新解释为该语义。
   */
  alwaysExcludeRepos?: string[];
  isPreset?: boolean;
  icon?: string;
}

export type HeaderMenuId =
  'repositories' | 'gists' | 'releases' | 'forks' | 'subscription' | 'settings';

export interface HeaderMenuItem {
  id: HeaderMenuId;
  visible: boolean;
  order: number;
}

export const defaultHeaderMenuConfig: HeaderMenuItem[] = [
  { id: 'repositories', visible: true, order: 0 },
  { id: 'gists', visible: true, order: 1 },
  { id: 'releases', visible: true, order: 2 },
  { id: 'forks', visible: true, order: 3 },
  { id: 'subscription', visible: true, order: 4 },
  { id: 'settings', visible: true, order: 5 },
];

export interface AccountWorkspace {
  repositories: Repository[];
  lastSync: string | null;
  gists: Gist[];
  starredGists: Gist[];
  selectedGistCategory: GistCategoryId;
  releases: Release[];
  releaseSubscriptions: number[];
  releaseSourceSettings: ReleaseSourceSettings;
  readReleases: number[];
  forks: ForkRepo[];
  readForks: number[];
  customCategories: Category[];
  hiddenDefaultCategoryIds: string[];
  categoryOrder: string[];
  defaultCategoryOverrides: Record<string, Partial<Category>>;
  smartViews: SmartView[];
  localAutoRules: import('./localRule').LocalAutoRule[];
  localRuleSettings: import('./localRule').LocalRuleSettings;
  aiBatchDrafts: AiBatchDraftItem[];
  categoryListIdMap: Record<string, string>;
  syncMode: SyncMode;
}

export interface AppState {
  // Auth
  user: GitHubUser | null;
  githubToken: string | null;
  isAuthenticated: boolean;
  hasHydrated: boolean;
  accountWorkspaces: Record<string, AccountWorkspace>;

  // Repositories
  repositories: Repository[];
  isLoading: boolean;
  isSyncingStars: boolean;
  lastSync: string | null;
  analyzingRepositoryIds: Set<number>;
  repositoryViewMode: 'grid' | 'list' | 'graph';
  /** 仓库卡片显示哪些字段（开发守则 §14）：只保存声明式开关 */
  repositoryCardFields: RepositoryCardFields;
  /** Quick-action order and toolbar visibility; hidden actions remain in the menu. */
  repositoryCardActions: RepositoryCardActionPreference[];
  /** Custom icons for plugins: mapping pluginId to built-in icon key. */
  pluginCustomIcons: Record<string, string>;

  // Theme tokens（开发守则 §14）：声明式外观偏好，落到 <html> 的 CSS 变量上
  themeTokens: ThemeTokens;

  // Gists
  gists: Gist[];
  starredGists: Gist[];
  localSnippets: Gist[];
  gistFolders: GistFolder[];
  snippetFolderMap: Record<string, string>;
  gistSearchFilters: GistSearchFilters;
  gistSearchResults: Gist[];
  selectedGistCategory: GistCategoryId;
  analyzingGistIds: Set<string>;

  // AI
  aiConfigs: AIConfig[];
  activeAIConfig: string | null;
  repositoryChatSettings: RepositoryChatSettings;
  aiCacheSettings: AICacheSettings;

  // Embedding
  embeddingConfigs: EmbeddingConfig[];
  activeEmbeddingConfig: string | null;

  // Vector Search
  vectorSearchConfig: VectorSearchConfig;
  vectorSearchStatus?: VectorSearchStatus;
  /** 按向量索引身份缓存的状态快照，切换存储后端/模型后再切回时可准确恢复。 */
  vectorSearchStatusByIdentity?: Record<string, VectorSearchStatus>;
  vectorIndexingState: VectorIndexingState;

  // Similar repositories view (triggered by "查找相似仓库")
  similarView: SimilarViewState | null;

  // WebDAV
  webdavConfigs: WebDAVConfig[];
  activeWebDAVConfig: string | null;
  lastBackup: string | null;

  // Secret Gist Cloud Sync metadata (persisted, never stores plaintext passphrase)
  gistSyncConfig: GistSyncConfig;

  // Search
  searchFilters: SearchFilters;
  searchResults: Repository[];
  /** 运行时 AI 搜索命中解释（不持久化，随新查询或重置清空） */
  searchMatchReasons: Record<number, string>;
  /** 是否在仓库卡片中显示单行匹配理由（运行时态） */
  showSearchMatchReasons: boolean;

  // Batch AI review drafts & undo snapshots (runtime-only, cleared on account switch)
  aiBatchDrafts: AiBatchDraftItem[];
  aiBatchReviewOpen: boolean;
  aiBatchUndoHistory: AiBatchUndoSnapshot[];

  // Releases
  releases: Release[];
  releaseSubscriptions: Set<number>;
  releaseSourceSettings: ReleaseSourceSettings;
  readReleases: Set<number>; // 新增：已读Release

  // Categories
  customCategories: Category[]; // 新增：自定义分类
  hiddenDefaultCategoryIds: string[];
  defaultCategoryOverrides: Record<string, Partial<Category>>;
  categoryOrder: string[]; // 新增：分类排序顺序
  collapsedSidebarCategoryCount: number; // 新增：折叠状态下显示的分类个数
  categoryMatchMode: CategoryMatchMode; // 分类匹配模式：按卡片展示标签（含自定义）或仅AI标签
  /** 用户保存的侧边栏智能视图（归属 core 分片，多账号隔离） */
  smartViews: SmartView[];
  /** 当前激活的智能视图 ID（运行时态，不持久化） */
  activeSmartViewId: string | null;
  /** 本地 IF-THEN 自动规则（归属 core 分片，多账号隔离） */
  localAutoRules: import('./localRule').LocalAutoRule[];
  /** 本地自动规则执行偏好（归属 core 分片，多账号隔离） */
  localRuleSettings: import('./localRule').LocalRuleSettings;
  /** 最近一次本地规则批量应用撤销快照（运行时内存态，不持久化） */
  localRuleUndoSnapshot: import('./localRule').LocalRuleUndoSnapshot | null;
  /** 桌面端本地工作区插件运行时状态（运行时内存态，不持久化） */
  localWorkspace: import('../store/slices/localWorkspaceSlice').LocalWorkspaceRuntimeState;

  // Asset Filters
  assetFilters: AssetFilter[]; // 新增：资源过滤器

  // UI
  /** 显示模式偏好：跟随系统时由 systemTheme 解析出实际深浅 */
  themeMode: ThemeMode;
  /** 操作系统当前深浅偏好（不持久化，仅跟随 system 模式使用） */
  systemTheme: 'light' | 'dark';
  /** 主题配色预设（默认 + 内置精选），见 constants/themePresets */
  themePresetLight: ThemePresetId;
  themePresetDark: ThemePresetId;
  currentView: 'repositories' | 'gists' | 'releases' | 'forks' | 'settings' | 'subscription';
  settingsReturnView:
    'repositories' | 'gists' | 'releases' | 'forks' | 'settings' | 'subscription' | null;
  selectedCategory: string;
  language: AppLanguage;
  /** README 文档翻译引擎（微软 / Google / AI），见 TranslationEngine */
  translationEngine: TranslationEngine;
  /** 自动翻译卡片上的仓库原始描述为界面语言（默认关闭；同语言/失败时显示原文） */
  autoTranslateRepoDescription: boolean;
  isSidebarCollapsed: boolean;
  readmeModalOpen: boolean;
  headerMenuConfig: HeaderMenuItem[];

  // Update
  updateNotification: UpdateNotification | null;
  /** 启动时自动检查更新（设置-通用-检查更新 中可关闭；关闭后仍可手动检查） */
  autoUpdateCheckEnabled: boolean;
  /** 用户选择"不再提示"的版本号：该版本仍为最新时不再自动提示，出新版本后自动失效 */
  updatePromptDismissedVersion: string | null;

  // Analysis Progress
  analysisProgress: AnalysisProgress;

  // Backend
  backendApiSecret: string | null;

  // MCP (local Electron prefs; backend uses SQLite settings when available)
  mcpConfig: McpServiceConfig;

  // Network Proxy
  proxyConfig: ProxyConfig;
  rpcDownloadConfig: RpcDownloadConfig;
  /** 本地路由偏好；不参与后端/autoSync 同步 */
  routeMode: RouteMode;

  // Fork Timeline View
  forks: ForkRepo[];
  readForks: Set<number>;

  // Fork Timeline View State
  forkSearchQuery: string;
  forkIsRefreshing: boolean;

  // Release Timeline View
  releaseViewMode: 'timeline' | 'repository';
  releaseShowMode: 'all' | 'unread' | 'updatable';
  releaseLatestMode: 'all' | 'latest';
  releaseSelectedFilters: string[];
  releaseSearchQuery: string;
  releaseExpandedRepositories: Set<number>;
  releaseIsRefreshing: boolean;
  includePreRelease: boolean; // whether to include pre-release in refresh

  // Backup/Export key inclusion preference
  includeKeysInBackup: boolean;

  // Discovery
  discoveryChannels: DiscoveryChannel[];
  discoveryRepos: Record<DiscoveryChannelId, DiscoveryRepo[]>;
  discoveryLastRefresh: Record<DiscoveryChannelId, string | null>;
  discoveryIsLoading: Record<DiscoveryChannelId, boolean>;
  discoveryIsLoadingMore: Record<DiscoveryChannelId, boolean>;
  discoveryError: Record<DiscoveryChannelId, string | null>;
  discoveryLoadMoreError: Record<DiscoveryChannelId, string | null>;
  discoveryHydrationState: Record<DiscoveryChannelId, DiscoveryHydrationState | null>;
  selectedDiscoveryChannel: DiscoveryChannelId;
  discoveryPlatform: DiscoveryPlatform;
  discoveryLanguage: ProgrammingLanguage;
  discoverySortBy: SortBy;
  discoverySortOrder: SortOrder;
  discoverySearchQuery: string;
  /** 仓库搜索模式：keyword=关键词（默认，行为不变）；semantic=AI 语义（全网仓库） */
  discoverySearchMode: 'keyword' | 'semantic';
  /** 语义搜索当前阶段（会话级，不持久化；原始阶段 id：expanding/recalling/enriching/reranking，null=不在搜索中） */
  discoverySearchPhase: string | null;
  /** 当前阶段的补充明细（如补全计数 "30/60"；会话级，不持久化） */
  discoverySearchPhaseDetail: string | null;
  /** 语义搜索空态原因（会话级，不持久化；recall_empty=召回为空，ai_empty=AI 判定空） */
  discoverySearchEmptyReason: 'recall_empty' | 'ai_empty' | null;
  discoverySelectedTopic: TopicCategory | null;
  discoveryHasMore: Record<DiscoveryChannelId, boolean>;
  discoveryNextPage: Record<DiscoveryChannelId, number>;
  discoveryTotalCount: Record<DiscoveryChannelId, number>;
  trendingTimeRange: TrendingTimeRange;
  /**
   * Trending 快照历史（开发守则 §7）：本地记录每次看到的榜单，用于算排名变化、首次上榜与
   * 连续上榜。按「周期 × 语言 × 自然日」去重，条数与天数都有上限。
   */
  trendingSnapshots: TrendingSnapshot[];
  /** 周刊频道过滤器：仅显示已被周刊收录（issue labels 含 'weekly'）的条目 */
  weeklyOnlyCollected: boolean;
  /** 周刊频道同步进度（会话级，不持久化） */
  weeklySyncStatus: WeeklySyncStatus | null;
  /** X 推文频道：关注博主列表（handle 不含 @，初始化含 geekbb） */
  xTweetFollows: XTweetFollow[];
  /**
   * X 推文频道：可选登录鉴权 Cookie（配置后走 GraphQL 抓取 + 历史翻页）。
   * 仅内存态，不持久化到 IndexedDB/localStorage（明文 Cookie 防同源脚本读取）。
   */
  xTweetAuth: XTweetAuth | null;
  /** X 鉴权修订号：每次 set/clear 递增的非敏感计数器，用于请求失效判定与列表刷新 */
  xTweetAuthRevision: number;
  /** X 推文频道同步/详情补全进度（会话级，不持久化） */
  xTweetSyncStatus: WeeklySyncStatus | null;
  /** Telegram 频道：关注频道列表（channel 不含 @，初始化含 geekhub23） */
  telegramFollows: TelegramFollow[];
  /** Telegram 频道同步/详情补全进度（会话级，不持久化） */
  telegramSyncStatus: WeeklySyncStatus | null;

  // Subscription
  subscriptionRepos: Record<string, SubscriptionRepo[]>;
  subscriptionLastRefresh: Record<string, string | null>;
  subscriptionChannels: SubscriptionChannel[];

  // GitHub Lists 同步模式：仅星标 / 星标及 list
  syncMode: SyncMode;

  // GitHub Lists 回写进度（会话级，不持久化）
  listsPush: ListsPushState;
  /** 分类 id → GitHub List id 的稳定映射（跨语言持久化，避免切换语言时重复建 list） */
  categoryListIdMap: Record<string, string>;
}

export interface SmartView {
  id: string;
  name: string;
  icon: string;
  categoryId: string;
  filters: SearchFilters;
  createdAt: string;
  updatedAt: string;
}

export type AiBatchConfidenceLevel = 'high' | 'medium' | 'low';

export interface AiBatchDraftItem {
  repoId: number;
  repoFullName: string;
  repoName: string;
  oldSummary?: string;
  oldTags: string[];
  oldPlatforms: string[];
  oldCategory?: string;
  categoryLocked: boolean;
  suggestedSummary?: string;
  suggestedTags: string[];
  suggestedPlatforms: string[];
  suggestedCategory?: string;
  /** 用户在审核抽屉中手动微调后的目标分类（null 显式表示「未分类」，未修改时等于 suggestedCategory ?? null） */
  selectedCategory?: string | null;
  categoryChanged: boolean;
  confidence: AiBatchConfidenceLevel;
  confidenceReasonKey?: string;
  selected: boolean;
  analyzedAt: string;
  failed?: boolean;
  errorMessage?: string;
}

export interface AiBatchUndoSnapshotEntry {
  repoId: number;
  before: Pick<
    Repository,
    | 'ai_summary'
    | 'ai_tags'
    | 'ai_platforms'
    | 'custom_category'
    | 'category_locked'
    | 'analyzed_at'
    | 'analysis_failed'
    | 'analysis_error'
  >;
}

export interface AiBatchUndoSnapshot {
  id: string;
  createdAt: string;
  affectedCount: number;
  entries: AiBatchUndoSnapshotEntry[];
}

export interface ListsPushState {
  isRunning: boolean;
  total: number;
  done: number;
  currentLabel: string | null;
  message: string | null;
  error: string | null;
}

/** GitHub 同步范围：'stars' = 仅星标仓库（现状）；'stars-and-lists' = 星标仓库及 Lists */
export type SyncMode = 'stars' | 'stars-and-lists';

export interface UpdateNotification {
  version: string;
  releaseDate: string;
  changelog: string[];
  downloadUrl: string;
  dismissed: boolean;
}

export interface AnalysisProgress {
  current: number;
  total: number;
}

export type DiscoveryPlatform = 'All' | 'Android' | 'Macos' | 'Windows' | 'Linux';

export type ProgrammingLanguage =
  | 'All'
  | 'Kotlin'
  | 'Java'
  | 'JavaScript'
  | 'TypeScript'
  | 'Python'
  | 'Swift'
  | 'Rust'
  | 'Go'
  | 'CSharp'
  | 'CPlusPlus'
  | 'C'
  | 'Dart'
  | 'Ruby'
  | 'PHP';

export type SortBy = 'BestMatch' | 'MostStars' | 'MostForks';

export type SortOrder = 'Descending' | 'Ascending';

export type DiscoveryChannelId =
  | 'trending'
  | 'hot-release'
  | 'following-radar'
  | 'most-popular'
  | 'topic'
  | 'x-tweet'
  | 'telegram'
  | 'weekly'
  | 'search'
  | 'code-search'
  | `external:${string}`;

export type DiscoveryChannelIcon =
  'trending' | 'rocket' | 'radar' | 'star' | 'tag' | 'tweet' | 'telegram' | 'weekly' | 'search';

/** 关注雷达时间窗（天） */
export type FollowingRadarWindowDays = 30 | 60 | 90;

/** 关注雷达排序方式 */
export type FollowingRadarSortBy = 'resonance' | 'recent';

/** 关注雷达中 Star 了某仓库的关注者记录 */
export interface FollowingRadarStargazer {
  login: string;
  avatar_url: string;
  html_url?: string;
  starred_at: string;
}

/** 仅 following-radar 频道：聚合的关注者星标共鸣信息 */
export interface FollowingRadarMeta {
  stargazers: FollowingRadarStargazer[];
  resonanceCount: number;
  latestStarredAt: string;
}

export type GitHubNotificationReason =
  | 'assign'
  | 'author'
  | 'comment'
  | 'ci_activity'
  | 'invitation'
  | 'manual'
  | 'mention'
  | 'review_requested'
  | 'security_alert'
  | 'security_advisory_credit'
  | 'state_change'
  | 'subscribed'
  | 'team_mention'
  | (string & {});

export interface GitHubNotificationThread {
  id: string;
  unread: boolean;
  reason: GitHubNotificationReason;
  updated_at: string;
  last_read_at: string | null;
  url: string;
  subscription_url?: string;
  subject: {
    title: string;
    url: string | null;
    latest_comment_url: string | null;
    type: string;
  };
  repository: {
    id: number;
    name: string;
    full_name: string;
    html_url: string;
    private?: boolean;
    owner?: {
      login: string;
      avatar_url: string;
    };
  };
}

export interface GitHubFollowingUser {
  id: number;
  login: string;
  avatar_url: string;
  html_url: string;
}

export interface GitHubStarredWithTimestamp {
  starred_at: string;
  repo: Repository;
}

/** 阮一峰周刊频道：来源 issue 的引用信息（周刊收录 = labels 含 'weekly'） */
export interface WeeklyIssueRef {
  number: number;
  title: string;
  html_url: string;
  labels: string[];
  createdAt: string;
}

/** 周刊频道同步/详情补全进度 */
export interface WeeklySyncStatus {
  phase: 'syncing' | 'enriching';
  current: number;
  total: number;
}

/** X 推文频道：一条关注配置（handle 不含 @） */
export interface XTweetFollow {
  handle: string;
  addedAt: string;
}

/**
 * X 推文频道：可选的登录态鉴权 Cookie（用户在设置中自行填写）。
 * 配置后改走 x.com GraphQL 接口：每位博主每页约 20 条推文且支持游标回溯
 * 历史翻页；留空则退回未登录抓取（每次仅最新一小批、无历史翻页）。
 */
export interface XTweetAuth {
  authToken: string;
  ct0: string;
}

/** X 推文频道：仓库来源推文的引用信息（正文缓存供"查看原贴"离线渲染） */
export interface XTweetRef {
  tweetId: string;
  /** 博主 handle（不含 @） */
  handle: string;
  displayName: string;
  /** 推文正文（RSS 输出的 HTML 片段） */
  content: string;
  /** 推文链接（https://x.com/<handle>/status/<id>） */
  html_url: string;
  createdAt: string;
}

/** Telegram 频道：一条关注配置（channel 不含 @） */
export interface TelegramFollow {
  channel: string;
  addedAt: string;
}

/** Telegram 频道：仓库来源消息的引用信息（正文缓存供"查看消息原文"离线渲染） */
export interface TelegramRef {
  /** 复合 ID `<channel>/<messageId>` */
  messageId: string;
  /** 频道名（不含 @） */
  channel: string;
  /** 频道显示名 */
  displayName: string;
  /** 消息正文（t.me 公开预览输出的 HTML 片段） */
  content: string;
  /** 消息链接（https://t.me/<channel>/<id>） */
  html_url: string;
  createdAt: string;
}

/** User-configured external discovery source formats. */
export type ExternalFeedKind = 'json' | 'rss';

export interface DiscoveryChannel {
  id: DiscoveryChannelId;
  name: string;
  nameEn: string;
  icon: DiscoveryChannelIcon;
  description: string;
  enabled: boolean;
  /** User-configured, public feed; only present for external channels. */
  sourceUrl?: string;
  /** Feed format of `sourceUrl`; omitted means the default JSON format. */
  sourceKind?: ExternalFeedKind;
}

export type DiscoveryHydrationStatus = 'full' | 'partial' | 'degraded';

export type DiscoveryHydrationReason = 'rate-limit' | 'api-error' | 'partial-error';

export interface DiscoveryHydrationState {
  status: DiscoveryHydrationStatus;
  reason?: DiscoveryHydrationReason;
}

export interface PaginatedDiscoveryRepositories {
  repos: DiscoveryRepo[];
  hasMore: boolean;
  nextPageIndex: number;
  totalCount?: number;
  hydrationStatus?: DiscoveryHydrationStatus;
  hydrationReason?: DiscoveryHydrationReason;
}

export interface DiscoveryRepo extends Repository {
  rank: number;
  channel: DiscoveryChannelId;
  platform: DiscoveryPlatform;
  /** Whether live GitHub API metadata was successfully hydrated (false when RSS fallback only). */
  metadataHydrated?: boolean;
  /** 仅 weekly 频道：该仓库对应的周刊投稿 issue */
  weeklyIssue?: WeeklyIssueRef;
  /** 仅 x-tweet 频道：该仓库来源的推文 */
  xTweet?: XTweetRef;
  /** 仅 telegram 频道：该仓库来源的频道消息 */
  telegram?: TelegramRef;
  /** 仅 following-radar 频道：关注者星标共鸣信息 */
  followingRadar?: FollowingRadarMeta;
}

export type TrendingTimeRange = 'daily' | 'weekly' | 'monthly';

export type TopicCategory =
  'ai' | 'ml' | 'database' | 'web' | 'mobile' | 'devtools' | 'security' | 'game';

// Subscription related types
export interface SubscriptionRepo extends Repository {
  rank: number;
  channel: 'most-stars' | 'most-forks' | 'most-dev' | 'trending';
}

// Subscription channel types
export interface SubscriptionChannel {
  id: string;
  name: string;
  nameEn: string;
  icon: string;
  description: string;
  enabled: boolean;
}

export const defaultSubscriptionChannels: SubscriptionChannel[] = [
  {
    id: 'most-stars',
    name: '最多星标',
    nameEn: 'Most Stars',
    icon: '⭐',
    description: 'GitHub 上星标数最多的项目 Top 10',
    enabled: true,
  },
  {
    id: 'most-forks',
    name: '最多复刻',
    nameEn: 'Most Forks',
    icon: '🍴',
    description: 'GitHub 上复刻数最多的项目 Top 10',
    enabled: true,
  },
  {
    id: 'most-dev',
    name: '热门开发者',
    nameEn: 'Top Developers',
    icon: '👤',
    description: 'GitHub 上最受关注的开发者 Top 10',
    enabled: true,
  },
  {
    id: 'trending',
    name: '热门趋势',
    nameEn: 'Trending',
    icon: '🔥',
    description: 'GitHub 上近期最受关注的项目 Top 10',
    enabled: true,
  },
];

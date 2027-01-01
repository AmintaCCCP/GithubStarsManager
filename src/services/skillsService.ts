import { createGitHubApiService } from './githubApiFactory';
import { repositoryChatCache } from './repositoryChatCache';
import { AIService } from './aiService';
import {
  computeGitBlobSha1,
  groupRemoteSkillAssets,
  validateSkillFrontmatter,
} from '../features/skills/application/skillsEngine';
import {
  cleanAiAnalysesCache,
  cleanBatchCheckpoint,
  cleanRemoteSkillsCache,
  cleanScenariosCache,
  type SkillsCleanupSummary,
} from '../features/skills/application/skillsCleanup';
import {
  buildIntentRerankPrompt,
  buildScenarioClassificationPrompt,
  parseIntentRerankResponse,
  parseScenarioClassificationResponse,
  type SkillScenario,
} from '../features/skills/application/skillScenarios';
import { createAbortError, isAbortError } from '../utils/abortUtils';
import type { AIConfig, Repository } from '../types';
import type {
  RemoteDiscoveredSkill,
  SkillAiAnalysis,
  SkillFileEntry,
  SkillProbeProgress,
  UnifiedSkillItem,
} from '../types/aiSkills';

const AI_ANALYSIS_STORAGE_KEY = 'gsm:ai-skills-analysis:v1';
const REMOTE_SKILLS_STORAGE_KEY = 'gsm:ai-skills-remote-cache:v1';
const SCENARIOS_STORAGE_KEY = 'gsm:ai-skills-scenarios:v1';
const BATCH_CHECKPOINT_STORAGE_KEY = 'gsm:ai-skills-batch-progress:v1';
const PROBE_INDEX_STORAGE_KEY = 'gsm:ai-skills-probe-index:v2';
const PROBE_SESSION_STORAGE_KEY = 'gsm:ai-skills-probe-session:v2';
const CLEANUP_SCHEMA_VERSION_KEY = 'gsm:ai-skills-cleanup-version:v2';
export const PROBE_RULE_VERSION = 2;
export const DEFAULT_PROBE_CONCURRENCY = 6;
export const MAX_REMOTE_FILE_BYTES = 256 * 1024;
export const SKILL_AI_PROMPT_VERSION = 'v2';

export interface ProbeIndexEntry {
  fingerprint: string;
  ruleVersion: number;
  status: 'ok' | 'error';
  probedAt: string;
  skills: RemoteDiscoveredSkill[];
}

export interface ProbeSessionCheckpoint {
  pendingRepoFullNames: string[];
  completed: number;
  total: number;
  skipped: number;
  discoveredCount: number;
  forceFull: boolean;
  paused: boolean;
  updatedAt: string;
}

function buildRemoteSkillFingerprintBasis(skill: UnifiedSkillItem): string {
  const remote = skill.remote;
  if (!remote) return skill.name;
  const fileEntries = [...(remote.files ?? [])]
    .map((f) => `${f.path}:${f.sha ?? ''}`)
    .sort()
    .join('|');
  return `${remote.commitSha ?? ''}:${fileEntries}`;
}

export function computeSkillContentFingerprint(
  skill: UnifiedSkillItem,
  contentOverride?: string,
): string {
  const hasLocalContent = Boolean(skill.local?.content || skill.local?.contentHash);
  let basis: string;
  if (!hasLocalContent && skill.remote) {
    basis = buildRemoteSkillFingerprintBasis(skill);
  } else if (hasLocalContent) {
    basis = skill.local?.content || skill.local?.contentHash || skill.name;
  } else if (typeof contentOverride === 'string' && contentOverride.length > 0) {
    basis = contentOverride;
  } else {
    basis = skill.name;
  }
  return computeGitBlobSha1(basis).slice(0, 16);
}

function isRetryableAiError(error: unknown): boolean {
  if (!error) return false;
  const status =
    (error as { status?: number; statusCode?: number }).status ??
    (error as { statusCode?: number }).statusCode;
  if (status === 429 || status === 408 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return (
    msg.includes('429') ||
    msg.includes('rate limit') ||
    msg.includes('too many requests') ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('network') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('fetch failed')
  );
}

async function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw createAbortError();
  }
  if (ms <= 0) return;
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const LANGUAGE_LABELS: Record<string, string> = {
  zh: 'Simplified Chinese (简体中文)',
  'zh-TW': 'Traditional Chinese (繁體中文)',
  en: 'English',
  ja: 'Japanese (日本語)',
  ko: 'Korean (한국어)',
  es: 'Spanish (Español)',
  fr: 'French (Français)',
  de: 'German (Deutsch)',
  'pt-BR': 'Brazilian Portuguese (Português)',
  ru: 'Russian (Русский)',
  ar: 'Arabic (العربية)',
};

export function loadSkillAiAnalyses(): Record<string, SkillAiAnalysis> {
  try {
    const raw = localStorage.getItem(AI_ANALYSIS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, SkillAiAnalysis>) : {};
  } catch {
    return {};
  }
}

export function saveSkillAiAnalysis(analysis: SkillAiAnalysis): Record<string, SkillAiAnalysis> {
  const current = loadSkillAiAnalyses();
  const next = { ...current, [analysis.skillId]: analysis };
  try {
    localStorage.setItem(AI_ANALYSIS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  return next;
}

export function loadCachedRemoteSkills(): RemoteDiscoveredSkill[] {
  try {
    const raw = localStorage.getItem(REMOTE_SKILLS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as RemoteDiscoveredSkill[]) : [];
  } catch {
    return [];
  }
}

export function saveCachedRemoteSkills(skills: RemoteDiscoveredSkill[]): void {
  try {
    localStorage.setItem(REMOTE_SKILLS_STORAGE_KEY, JSON.stringify(skills));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadProbeIndex(): Record<string, ProbeIndexEntry> {
  try {
    const raw = localStorage.getItem(PROBE_INDEX_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, ProbeIndexEntry>)
      : {};
  } catch {
    return {};
  }
}

export function saveProbeIndex(index: Record<string, ProbeIndexEntry>): void {
  try {
    localStorage.setItem(PROBE_INDEX_STORAGE_KEY, JSON.stringify(index));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadProbeSessionCheckpoint(): ProbeSessionCheckpoint | null {
  try {
    const raw = localStorage.getItem(PROBE_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ProbeSessionCheckpoint> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (!Array.isArray(parsed.pendingRepoFullNames) || parsed.pendingRepoFullNames.length === 0) {
      return null;
    }
    return {
      pendingRepoFullNames: parsed.pendingRepoFullNames.filter(
        (name): name is string => typeof name === 'string' && name.trim().length > 0,
      ),
      completed: Number.isFinite(parsed.completed) ? Math.max(0, Number(parsed.completed)) : 0,
      total: Number.isFinite(parsed.total) ? Math.max(1, Number(parsed.total)) : 1,
      skipped: Number.isFinite(parsed.skipped) ? Math.max(0, Number(parsed.skipped)) : 0,
      discoveredCount: Number.isFinite(parsed.discoveredCount)
        ? Math.max(0, Number(parsed.discoveredCount))
        : 0,
      forceFull: parsed.forceFull === true,
      paused: parsed.paused === true,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function saveProbeSessionCheckpoint(checkpoint: ProbeSessionCheckpoint | null): void {
  try {
    if (!checkpoint) {
      localStorage.removeItem(PROBE_SESSION_STORAGE_KEY);
    } else {
      localStorage.setItem(PROBE_SESSION_STORAGE_KEY, JSON.stringify(checkpoint));
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function clearProbeIndexAndSession(): void {
  try {
    localStorage.removeItem(PROBE_INDEX_STORAGE_KEY);
    localStorage.removeItem(PROBE_SESSION_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

function performSkillsStorageCleanup(options?: { resetProbeIndex?: boolean }): {
  summary: SkillsCleanupSummary;
  cleanedRemoteSkills: RemoteDiscoveredSkill[];
  cleanedAiAnalyses: Record<string, SkillAiAnalysis>;
} {
  let rawRemote: unknown = [];
  let rawAi: unknown = {};
  let rawScenarios: unknown = [];
  let rawBatch: unknown = null;

  try {
    const r = localStorage.getItem(REMOTE_SKILLS_STORAGE_KEY);
    if (r) rawRemote = JSON.parse(r);
  } catch {
    rawRemote = [];
  }
  try {
    const a = localStorage.getItem(AI_ANALYSIS_STORAGE_KEY);
    if (a) rawAi = JSON.parse(a);
  } catch {
    rawAi = {};
  }
  try {
    const s = localStorage.getItem(SCENARIOS_STORAGE_KEY);
    if (s) rawScenarios = JSON.parse(s);
  } catch {
    rawScenarios = [];
  }
  try {
    const b = localStorage.getItem(BATCH_CHECKPOINT_STORAGE_KEY);
    if (b) rawBatch = JSON.parse(b);
  } catch {
    rawBatch = null;
  }

  const remoteRes = cleanRemoteSkillsCache(rawRemote);
  const validRemoteIds = new Set(remoteRes.cleaned.map((s) => s.id));
  const aiRes = cleanAiAnalysesCache(rawAi, validRemoteIds);
  const scenariosRes = cleanScenariosCache(rawScenarios, validRemoteIds);
  const batchRes = cleanBatchCheckpoint(rawBatch, validRemoteIds);

  const summary: SkillsCleanupSummary = {
    removedRemoteSkills: remoteRes.removedCount,
    removedAiAnalyses: aiRes.removedCount,
    removedScenarioRefs: scenariosRes.removedRefs,
    removedDuplicateScenarios: scenariosRes.removedDuplicates,
    removedCheckpointIds: batchRes.removedCount,
    totalCleaned:
      remoteRes.removedCount +
      aiRes.removedCount +
      scenariosRes.removedRefs +
      scenariosRes.removedDuplicates +
      batchRes.removedCount,
  };

  try {
    if (remoteRes.removedCount > 0) {
      localStorage.setItem(REMOTE_SKILLS_STORAGE_KEY, JSON.stringify(remoteRes.cleaned));
    }
    if (aiRes.removedCount > 0) {
      localStorage.setItem(AI_ANALYSIS_STORAGE_KEY, JSON.stringify(aiRes.cleaned));
    }
    if (scenariosRes.removedRefs > 0 || scenariosRes.removedDuplicates > 0) {
      localStorage.setItem(SCENARIOS_STORAGE_KEY, JSON.stringify(scenariosRes.cleaned));
    }
    if (batchRes.removedCount > 0) {
      if (batchRes.cleaned) {
        localStorage.setItem(BATCH_CHECKPOINT_STORAGE_KEY, JSON.stringify(batchRes.cleaned));
      } else {
        localStorage.removeItem(BATCH_CHECKPOINT_STORAGE_KEY);
      }
    }
    if (options?.resetProbeIndex) {
      clearProbeIndexAndSession();
    }
  } catch {
    // Ignore storage quota errors
  }

  return {
    summary,
    cleanedRemoteSkills: remoteRes.cleaned,
    cleanedAiAnalyses: aiRes.cleaned,
  };
}

export function runSkillsStorageAutoCleanup(): {
  ran: boolean;
  summary: SkillsCleanupSummary;
  cleanedRemoteSkills: RemoteDiscoveredSkill[];
  cleanedAiAnalyses: Record<string, SkillAiAnalysis>;
} {
  try {
    const alreadyMigrated = localStorage.getItem(CLEANUP_SCHEMA_VERSION_KEY) === '2';
    const result = performSkillsStorageCleanup({ resetProbeIndex: !alreadyMigrated });
    if (!alreadyMigrated) {
      localStorage.setItem(CLEANUP_SCHEMA_VERSION_KEY, '2');
    }
    return { ran: true, ...result };
  } catch {
    return {
      ran: false,
      summary: {
        removedRemoteSkills: 0,
        removedAiAnalyses: 0,
        removedScenarioRefs: 0,
        removedDuplicateScenarios: 0,
        removedCheckpointIds: 0,
        totalCleaned: 0,
      },
      cleanedRemoteSkills: loadCachedRemoteSkills(),
      cleanedAiAnalyses: loadSkillAiAnalyses(),
    };
  }
}

export function runDeepSkillsCacheCleanup(): {
  summary: SkillsCleanupSummary;
  cleanedRemoteSkills: RemoteDiscoveredSkill[];
  cleanedAiAnalyses: Record<string, SkillAiAnalysis>;
} {
  const result = performSkillsStorageCleanup({ resetProbeIndex: true });
  try {
    localStorage.setItem(CLEANUP_SCHEMA_VERSION_KEY, '2');
  } catch {
    // Ignore storage errors
  }
  return result;
}

function isLikelyAiSkillRepository(repo: Repository): boolean {
  const text = [
    repo.full_name,
    repo.description ?? '',
    repo.ai_summary ?? '',
    ...(repo.topics ?? []),
    ...(repo.ai_tags ?? []),
  ]
    .join(' ')
    .toLowerCase();
  return /\b(skill|skills|claude|codex|cursor|cursorrules|agent|agents|mcp|prompt|prompts|copilot|windsurf|llm|ai)\b/.test(
    text,
  );
}

function buildRepoFingerprint(repo: Repository): string {
  const branch = repo.default_branch || 'main';
  return `${branch}:${repo.pushed_at || repo.updated_at || 'latest'}`;
}

export async function probeStarredRepositoriesForSkills(params: {
  repositories: Repository[];
  githubToken: string;
  offset?: number;
  limit?: number;
  replaceCache?: boolean;
  forceFull?: boolean;
  concurrency?: number;
  resumeFromCheckpoint?: ProbeSessionCheckpoint | null;
  shouldPause?: () => boolean;
  shouldStop?: () => boolean;
  signal?: AbortSignal;
  onProgress?: (progress: SkillProbeProgress) => void;
}): Promise<RemoteDiscoveredSkill[]> {
  if (params.signal?.aborted) {
    throw createAbortError();
  }
  const api = createGitHubApiService(params.githubToken);
  const sorted = [...params.repositories].sort((a, b) => {
    const aLikely = isLikelyAiSkillRepository(a) ? 1 : 0;
    const bLikely = isLikelyAiSkillRepository(b) ? 1 : 0;
    if (aLikely !== bLikely) return bLikely - aLikely;
    return (b.stargazers_count ?? 0) - (a.stargazers_count ?? 0);
  });

  const isPaginated = (params.offset ?? 0) > 0 || typeof params.limit === 'number';
  const start = Math.max(0, params.offset ?? 0);
  const end =
    typeof params.limit === 'number' && params.limit > 0 ? start + params.limit : sorted.length;
  let candidates = sorted.slice(start, end);

  const checkpoint = params.resumeFromCheckpoint ?? null;
  let completed = checkpoint ? checkpoint.completed : 0;
  let skipped = checkpoint ? checkpoint.skipped : 0;
  const total = checkpoint ? Math.max(checkpoint.total, candidates.length) : candidates.length;

  if (checkpoint && checkpoint.pendingRepoFullNames.length > 0) {
    const pendingSet = new Set(checkpoint.pendingRepoFullNames);
    candidates = candidates.filter((repo) => pendingSet.has(repo.full_name));
  }

  const probeIndex = params.forceFull ? {} : loadProbeIndex();
  const discoveredByRepo = new Map<string, RemoteDiscoveredSkill[]>();
  const existingCached = loadCachedRemoteSkills();
  for (const item of existingCached) {
    const list = discoveredByRepo.get(item.repoFullName) ?? [];
    list.push(item);
    discoveredByRepo.set(item.repoFullName, list);
  }
  const candidateRepoSet = new Set(candidates.map((r) => r.full_name));

  const pendingRepoSet = new Set(candidates.map((r) => r.full_name));
  const queue = [...candidates];
  const concurrency = Math.max(1, Math.min(12, params.concurrency ?? DEFAULT_PROBE_CONCURRENCY));
  let paused = false;
  let stopped = false;

  const collectAllDiscovered = (): RemoteDiscoveredSkill[] => {
    const dedup = new Map<string, RemoteDiscoveredSkill>();
    for (const list of discoveredByRepo.values()) {
      for (const skill of list) {
        dedup.set(skill.id, skill);
      }
    }
    return Array.from(dedup.values());
  };

  const validateCandidateSkills = async (
    repo: Repository,
    branch: string,
    grouped: RemoteDiscoveredSkill[],
  ): Promise<RemoteDiscoveredSkill[]> => {
    const [owner, name] = repo.full_name.split('/');
    const validated: RemoteDiscoveredSkill[] = [];
    for (const item of grouped) {
      if (params.signal?.aborted) {
        throw createAbortError();
      }
      // Only enforce SKILL.md frontmatter validation on skill_md / claude_skill bundles
      if (item.kind !== 'skill_md' && item.kind !== 'claude_skill') {
        validated.push(item);
        continue;
      }
      try {
        let cachedFile = await repositoryChatCache.getFile(
          item.repoFullName,
          item.commitSha,
          item.entryPath,
        );
        if (!cachedFile && typeof api.getRepositoryFile === 'function') {
          const fetched = await api.getRepositoryFile(
            owner,
            name,
            item.entryPath,
            branch,
            params.signal,
          );
          if (fetched && typeof fetched.content === 'string') {
            cachedFile = fetched;
            try {
              await repositoryChatCache.putFile(item.repoFullName, item.commitSha, fetched);
            } catch {
              // Ignore cache write errors
            }
          }
        }
        // If file content is available, strictly validate frontmatter and enrich name/description
        if (cachedFile && typeof cachedFile.content === 'string') {
          const fmCheck = validateSkillFrontmatter(cachedFile.content);
          if (!fmCheck.valid) {
            continue;
          }
          validated.push({
            ...item,
            name: fmCheck.name || item.name,
            description: fmCheck.description || item.description,
          });
        } else if (typeof api.getRepositoryFile !== 'function') {
          // Fallback only when file endpoint is unavailable in minimal mocks
          validated.push(item);
        }
      } catch (err) {
        if (isAbortError(err, params.signal)) {
          throw createAbortError();
        }
        // A transient fetch/rate-limit failure must not drop a tree-derived skill from the cache.
        validated.push(item);
      }
    }
    return validated;
  };

  const worker = async () => {
    while (queue.length > 0) {
      if (params.signal?.aborted) {
        throw createAbortError();
      }
      if (params.shouldStop?.()) {
        stopped = true;
        break;
      }
      if (params.shouldPause?.()) {
        paused = true;
        break;
      }
      const repo = queue.shift();
      if (!repo) break;

      const [owner, name] = repo.full_name.split('/');
      if (!owner || !name) {
        pendingRepoSet.delete(repo.full_name);
        completed += 1;
        continue;
      }

      const branch = repo.default_branch || 'main';
      const fingerprint = buildRepoFingerprint(repo);

      // Incremental index hit: skip network request completely
      const indexed = !params.forceFull ? probeIndex[repo.full_name] : undefined;
      if (
        indexed &&
        indexed.status === 'ok' &&
        indexed.ruleVersion === PROBE_RULE_VERSION &&
        indexed.fingerprint === fingerprint
      ) {
        const cleanedIndexed = cleanRemoteSkillsCache(indexed.skills).cleaned;
        if (cleanedIndexed.length > 0) {
          discoveredByRepo.set(repo.full_name, cleanedIndexed);
        } else {
          discoveredByRepo.delete(repo.full_name);
        }
        pendingRepoSet.delete(repo.full_name);
        skipped += 1;
        completed += 1;
        params.onProgress?.({
          completed,
          total,
          skipped,
          discovered: collectAllDiscovered().length,
          repoFullName: repo.full_name,
          status: 'running',
        });
        continue;
      }

      params.onProgress?.({
        completed,
        total,
        skipped,
        discovered: collectAllDiscovered().length,
        repoFullName: repo.full_name,
        status: 'running',
      });

      if (params.signal?.aborted) {
        throw createAbortError();
      }

      try {
        let tree = await repositoryChatCache.getTree(repo.full_name, fingerprint);
        if (params.signal?.aborted) {
          throw createAbortError();
        }
        if (!tree) {
          tree = await api.getRepositoryTree(owner, name, branch, params.signal);
          if (params.signal?.aborted) {
            throw createAbortError();
          }
          await repositoryChatCache.putTree(repo.full_name, fingerprint, tree);
        }
        const grouped = groupRemoteSkillAssets({
          repoFullName: repo.full_name,
          repoHtmlUrl: repo.html_url,
          defaultBranch: branch,
          commitSha: tree.sha || fingerprint,
          stargazersCount: repo.stargazers_count,
          entries: tree.entries,
        });
        const validSkills = await validateCandidateSkills(repo, branch, grouped);
        if (validSkills.length > 0) {
          discoveredByRepo.set(repo.full_name, validSkills);
        } else {
          discoveredByRepo.delete(repo.full_name);
        }
        probeIndex[repo.full_name] = {
          fingerprint,
          ruleVersion: PROBE_RULE_VERSION,
          status: 'ok',
          probedAt: new Date().toISOString(),
          skills: validSkills,
        };
      } catch (error) {
        if (isAbortError(error, params.signal)) {
          throw createAbortError();
        }
        probeIndex[repo.full_name] = {
          fingerprint,
          ruleVersion: PROBE_RULE_VERSION,
          status: 'error',
          probedAt: new Date().toISOString(),
          skills: [],
        };
      }

      if (params.signal?.aborted) {
        throw createAbortError();
      }
      pendingRepoSet.delete(repo.full_name);
      completed += 1;
      params.onProgress?.({
        completed,
        total,
        skipped,
        discovered: collectAllDiscovered().length,
        repoFullName: repo.full_name,
        status: paused ? 'paused' : stopped ? 'stopped' : 'running',
      });
    }
  };

  const workerCount = Math.min(concurrency, Math.max(1, queue.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  if (params.signal?.aborted) {
    throw createAbortError();
  }

  const discovered = collectAllDiscovered();
  saveProbeIndex(probeIndex);

  if (paused && pendingRepoSet.size > 0) {
    saveCachedRemoteSkills(discovered);
    saveProbeSessionCheckpoint({
      pendingRepoFullNames: Array.from(pendingRepoSet),
      completed,
      total,
      skipped,
      discoveredCount: discovered.length,
      forceFull: Boolean(params.forceFull),
      paused: true,
      updatedAt: new Date().toISOString(),
    });
    params.onProgress?.({
      completed,
      total,
      skipped,
      discovered: discovered.length,
      repoFullName: '',
      status: 'paused',
    });
    return discovered;
  }

  if (stopped) {
    saveProbeSessionCheckpoint(null);
    saveCachedRemoteSkills(discovered);
    params.onProgress?.({
      completed,
      total,
      skipped,
      discovered: discovered.length,
      repoFullName: '',
      status: 'stopped',
    });
    return discovered;
  }

  saveProbeSessionCheckpoint(null);
  const shouldReplace = params.replaceCache ?? (!isPaginated && !checkpoint);
  if (shouldReplace) {
    for (const repoFullName of Array.from(discoveredByRepo.keys())) {
      if (!candidateRepoSet.has(repoFullName)) {
        discoveredByRepo.delete(repoFullName);
      }
    }
    const finalDiscovered = collectAllDiscovered();
    saveCachedRemoteSkills(finalDiscovered);
    return finalDiscovered;
  } else {
    const existing = loadCachedRemoteSkills();
    const merged = new Map<string, RemoteDiscoveredSkill>();
    for (const item of existing) {
      merged.set(item.id, item);
    }
    for (const item of discovered) {
      merged.set(item.id, item);
    }
    saveCachedRemoteSkills(Array.from(merged.values()));
  }
  return discovered;
}

export async function loadRemoteSkillSingleFile(params: {
  skill: RemoteDiscoveredSkill;
  file: SkillFileEntry;
  githubToken: string;
  signal?: AbortSignal;
  maxBytes?: number;
}): Promise<SkillFileEntry> {
  const [owner, name] = params.skill.repoFullName.split('/');
  if (!owner || !name) {
    throw new Error(`Invalid skill repository name: ${params.skill.repoFullName}`);
  }
  if (params.signal?.aborted) {
    throw createAbortError();
  }
  const maxBytes = params.maxBytes ?? MAX_REMOTE_FILE_BYTES;
  if (typeof params.file.size === 'number' && params.file.size > maxBytes) {
    return {
      ...params.file,
      tooLarge: true,
      content: undefined,
    };
  }

  const api = createGitHubApiService(params.githubToken);
  let cached = await repositoryChatCache.getFile(
    params.skill.repoFullName,
    params.skill.commitSha,
    params.file.path,
  );
  if (params.signal?.aborted) {
    throw createAbortError();
  }
  if (!cached || typeof cached.content !== 'string') {
    cached = await api.getRepositoryFile(
      owner,
      name,
      params.file.path,
      params.skill.defaultBranch,
      params.signal,
    );
    if (params.signal?.aborted) {
      throw createAbortError();
    }
    try {
      await repositoryChatCache.putFile(params.skill.repoFullName, params.skill.commitSha, cached);
    } catch {
      // Cache write failures must not fail a successfully fetched file.
    }
  }
  if (!cached || typeof cached.content !== 'string') {
    throw new Error('Remote skill file returned no content');
  }
  const contentBytes = cached.size ?? new TextEncoder().encode(cached.content).byteLength;
  if (contentBytes > maxBytes) {
    return {
      ...params.file,
      size: contentBytes,
      sha: cached.sha || params.file.sha,
      tooLarge: true,
      content: undefined,
    };
  }
  return {
    ...params.file,
    content: cached.content,
    sha: cached.sha || params.file.sha,
    size: contentBytes,
    tooLarge: false,
  };
}

export async function loadRemoteSkillFiles(params: {
  skill: RemoteDiscoveredSkill;
  githubToken: string;
  signal?: AbortSignal;
}): Promise<SkillFileEntry[]> {
  const [owner, name] = params.skill.repoFullName.split('/');
  if (!owner || !name) {
    throw new Error(`Invalid skill repository name: ${params.skill.repoFullName}`);
  }
  if (params.signal?.aborted) {
    throw createAbortError();
  }
  const api = createGitHubApiService(params.githubToken);

  const loaded: SkillFileEntry[] = [];
  const failures: string[] = [];
  for (const file of params.skill.files) {
    if (params.signal?.aborted) {
      throw createAbortError();
    }
    try {
      let cached = await repositoryChatCache.getFile(
        params.skill.repoFullName,
        params.skill.commitSha,
        file.path,
      );
      if (params.signal?.aborted) {
        throw createAbortError();
      }
      if (!cached || typeof cached.content !== 'string') {
        cached = await api.getRepositoryFile(
          owner,
          name,
          file.path,
          params.skill.defaultBranch,
          params.signal,
        );
        if (params.signal?.aborted) {
          throw createAbortError();
        }
        try {
          await repositoryChatCache.putFile(
            params.skill.repoFullName,
            params.skill.commitSha,
            cached,
          );
        } catch {
          // Cache write failures must not fail a successfully fetched file.
        }
      }
      if (!cached || typeof cached.content !== 'string') {
        throw new Error('Remote skill file returned no content');
      }
      loaded.push({
        ...file,
        content: cached.content,
        sha: cached.sha || file.sha,
        size: cached.size ?? file.size,
      });
    } catch (error) {
      if (isAbortError(error, params.signal)) {
        throw createAbortError();
      }
      const detail = error instanceof Error ? error.message : String(error);
      failures.push(`${file.relativePath || file.path}: ${detail}`);
    }
  }
  if (params.signal?.aborted) {
    throw createAbortError();
  }
  if (failures.length > 0) {
    throw new Error(`Failed to load ${failures.length} skill file(s): ${failures.join('; ')}`);
  }
  return loaded;
}

export async function analyzeSkillWithAi(params: {
  skill: UnifiedSkillItem;
  content: string;
  aiConfig: AIConfig;
  language: string;
  signal?: AbortSignal;
  maxRetries?: number;
  baseDelayMs?: number;
}): Promise<SkillAiAnalysis> {
  const aiService = new AIService(params.aiConfig);
  const targetLanguage = LANGUAGE_LABELS[params.language] || params.language || 'English';
  const canonicalContent = params.skill.local?.content || params.content;
  const snippet = canonicalContent.slice(0, 6000);
  const maxRetries = Math.max(0, params.maxRetries ?? 3);
  const baseDelayMs = Math.max(0, params.baseDelayMs ?? 1200);

  let result: { text?: string } | null = null;
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (params.signal?.aborted) {
      throw createAbortError();
    }
    try {
      result = await aiService.generateChatTextDetailed({
        purpose: 'internal-json',
        temperature: 0.2,
        maxTokens: 1200,
        signal: params.signal,
        system: [
          'You analyze AI Agent Skills (SKILL.md, AGENTS.md, .cursorrules, CLAUDE.md, mcp.json).',
          `You MUST respond strictly in ${targetLanguage}.`,
          'Return ONLY a valid JSON object with exactly two keys:',
          '- "description": a concise 1-2 sentence functional summary strictly in the target language.',
          '- "tags": an array of 3 to 5 short, normalized tags (in the target language or standard technical terms like "MCP", "Git", "Testing").',
        ].join('\n'),
        user: [
          `Skill name: ${params.skill.name}`,
          params.skill.sourceRepo ? `Source repo: ${params.skill.sourceRepo}` : '',
          'Content:',
          snippet || params.skill.description,
        ]
          .filter(Boolean)
          .join('\n'),
      });
      break;
    } catch (error) {
      if (isAbortError(error, params.signal)) {
        throw createAbortError();
      }
      lastError = error;
      if (attempt < maxRetries && isRetryableAiError(error)) {
        const delay = baseDelayMs * Math.pow(2, attempt);
        await sleepWithAbort(delay, params.signal);
        continue;
      }
      throw error;
    }
  }
  if (!result) {
    throw lastError instanceof Error ? lastError : new Error('AI analysis failed');
  }

  const rawText = (result.text || '').trim();
  const jsonMatch = rawText.match(/\{[\s\S]*\}/);
  let parsed: { description?: unknown; tags?: unknown } = {};
  if (jsonMatch) {
    try {
      parsed = JSON.parse(jsonMatch[0]);
    } catch {
      parsed = {};
    }
  }

  const description =
    typeof parsed.description === 'string' && parsed.description.trim()
      ? parsed.description.trim()
      : params.skill.description || params.skill.name;

  const tags = Array.isArray(parsed.tags)
    ? parsed.tags
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim())
        .slice(0, 6)
    : [];

  const analysis: SkillAiAnalysis = {
    skillId: params.skill.id,
    description,
    tags,
    language: params.language,
    analyzedAt: new Date().toISOString(),
    contentHash: computeSkillContentFingerprint(params.skill),
    promptVersion: SKILL_AI_PROMPT_VERSION,
  };
  saveSkillAiAnalysis(analysis);
  return analysis;
}

export async function classifySkillsToScenariosWithAi(params: {
  skills: UnifiedSkillItem[];
  aiConfig: AIConfig;
  language: string;
  signal?: AbortSignal;
}): Promise<SkillScenario[]> {
  const aiService = new AIService(params.aiConfig);
  const targetLanguage = LANGUAGE_LABELS[params.language] || params.language || 'English';
  const prompt = buildScenarioClassificationPrompt(params.skills, targetLanguage);
  const result = await aiService.generateChatTextDetailed({
    purpose: 'internal-json',
    temperature: 0.2,
    maxTokens: 1600,
    signal: params.signal,
    system: prompt.system,
    user: prompt.user,
  });
  return parseScenarioClassificationResponse(
    result.text || '',
    params.skills,
    undefined,
    params.language,
  );
}

export async function rerankSkillsByIntentWithAi(params: {
  skills: UnifiedSkillItem[];
  query: string;
  aiConfig: AIConfig;
  signal?: AbortSignal;
}): Promise<string[]> {
  const aiService = new AIService(params.aiConfig);
  const prompt = buildIntentRerankPrompt(params.skills, params.query);
  const result = await aiService.generateChatTextDetailed({
    purpose: 'internal-json',
    temperature: 0.1,
    maxTokens: 800,
    signal: params.signal,
    system: prompt.system,
    user: prompt.user,
  });
  const validIds = new Set(params.skills.map((s) => s.id));
  return parseIntentRerankResponse(result.text || '', validIds);
}

export async function starSkillSourceRepo(
  repoFullName: string,
  githubToken: string,
): Promise<void> {
  const [owner, repo] = repoFullName.split('/');
  if (!owner || !repo) throw new Error('Invalid repository name');
  const api = createGitHubApiService(githubToken);
  await api.starRepository(owner, repo);
}

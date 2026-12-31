import { createGitHubApiService } from './githubApiFactory';
import { repositoryChatCache } from './repositoryChatCache';
import { AIService } from './aiService';
import {
  computeGitBlobSha1,
  groupRemoteSkillAssets,
} from '../features/skills/application/skillsEngine';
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
  UnifiedSkillItem,
} from '../types/aiSkills';

const AI_ANALYSIS_STORAGE_KEY = 'gsm:ai-skills-analysis:v1';
const REMOTE_SKILLS_STORAGE_KEY = 'gsm:ai-skills-remote-cache:v1';
export const SKILL_AI_PROMPT_VERSION = 'v2';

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
  } else if (typeof contentOverride === 'string' && contentOverride.length > 0) {
    basis = contentOverride;
  } else {
    basis = skill.local?.content || skill.local?.contentHash || skill.name;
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

export async function probeStarredRepositoriesForSkills(params: {
  repositories: Repository[];
  githubToken: string;
  offset?: number;
  limit?: number;
  replaceCache?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: { completed: number; total: number; repoFullName: string }) => void;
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
  const start = Math.max(0, params.offset ?? 0);
  const end =
    typeof params.limit === 'number' && params.limit > 0 ? start + params.limit : sorted.length;
  const candidates = sorted.slice(start, end);

  const discovered: RemoteDiscoveredSkill[] = [];
  let completed = 0;

  for (const repo of candidates) {
    if (params.signal?.aborted) {
      throw createAbortError();
    }
    const [owner, name] = repo.full_name.split('/');
    if (!owner || !name) {
      completed += 1;
      continue;
    }
    const branch = repo.default_branch || 'main';
    params.onProgress?.({ completed, total: candidates.length, repoFullName: repo.full_name });
    if (params.signal?.aborted) {
      throw createAbortError();
    }
    try {
      const cacheKeySha = `${branch}:${repo.pushed_at || repo.updated_at || 'latest'}`;
      let tree = await repositoryChatCache.getTree(repo.full_name, cacheKeySha);
      if (params.signal?.aborted) {
        throw createAbortError();
      }
      if (!tree) {
        tree = await api.getRepositoryTree(owner, name, branch, params.signal);
        if (params.signal?.aborted) {
          throw createAbortError();
        }
        await repositoryChatCache.putTree(repo.full_name, cacheKeySha, tree);
      }
      const grouped = groupRemoteSkillAssets({
        repoFullName: repo.full_name,
        repoHtmlUrl: repo.html_url,
        defaultBranch: branch,
        commitSha: tree.sha || cacheKeySha,
        stargazersCount: repo.stargazers_count,
        entries: tree.entries,
      });
      discovered.push(...grouped);
    } catch (error) {
      if (isAbortError(error, params.signal)) {
        throw createAbortError();
      }
      // Skip inaccessible or empty repositories gracefully
    }
    if (params.signal?.aborted) {
      throw createAbortError();
    }
    completed += 1;
  }

  if (params.signal?.aborted) {
    throw createAbortError();
  }
  const isPaginated = (params.offset ?? 0) > 0 || typeof params.limit === 'number';
  const shouldReplace = params.replaceCache ?? !isPaginated;
  if (shouldReplace) {
    saveCachedRemoteSkills(discovered);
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
  const snippet = params.content.slice(0, 6000);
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
    contentHash: computeSkillContentFingerprint(params.skill, params.content),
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

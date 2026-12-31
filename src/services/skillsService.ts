import { createGitHubApiService } from './githubApiFactory';
import { repositoryChatCache } from './repositoryChatCache';
import { AIService } from './aiService';
import { groupRemoteSkillAssets } from '../features/skills/application/skillsEngine';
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
  limit?: number;
  signal?: AbortSignal;
  onProgress?: (progress: { completed: number; total: number; repoFullName: string }) => void;
}): Promise<RemoteDiscoveredSkill[]> {
  if (params.signal?.aborted) {
    throw createAbortError();
  }
  const api = createGitHubApiService(params.githubToken);
  const candidates = [...params.repositories]
    .sort((a, b) => {
      const aLikely = isLikelyAiSkillRepository(a) ? 1 : 0;
      const bLikely = isLikelyAiSkillRepository(b) ? 1 : 0;
      if (aLikely !== bLikely) return bLikely - aLikely;
      return (b.stargazers_count ?? 0) - (a.stargazers_count ?? 0);
    })
    .slice(0, params.limit ?? 40);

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
  saveCachedRemoteSkills(discovered);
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
}): Promise<SkillAiAnalysis> {
  const aiService = new AIService(params.aiConfig);
  const targetLanguage = LANGUAGE_LABELS[params.language] || params.language || 'English';
  const snippet = params.content.slice(0, 6000);

  const result = await aiService.generateChatTextDetailed({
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
  };
  saveSkillAiAnalysis(analysis);
  return analysis;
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

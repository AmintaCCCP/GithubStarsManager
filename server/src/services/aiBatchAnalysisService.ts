import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { config } from '../config.js';
import { acquireProfileDb, getDb, releaseProfileDb, runWithProfileDb } from '../db/connection.js';
import { buildAiRequestTarget, isOpenAiStyleApiType, normalizeReasoningEffort } from './aiEndpoint.js';
import { decrypt } from './crypto.js';
import { logger } from './logger.js';
import { proxyRequest, type ProxyConfig } from './proxyService.js';

export type BatchAnalysisScope = 'all' | 'unanalyzed' | 'failed' | 'selected';
export type BatchAnalysisJobStatus = 'running' | 'paused' | 'completed' | 'stopped' | 'failed';

export interface BatchAnalysisCategoryInput {
  id?: string;
  name: string;
  keywords?: string[];
  isCustom?: boolean;
}

export interface StartBatchAnalysisInput {
  repositoryIds: number[];
  configId: string;
  scope?: BatchAnalysisScope;
  language?: string;
  concurrency?: number;
  requestsPerMinute?: number;
  categories?: BatchAnalysisCategoryInput[];
  clientRequestId?: string;
}

export interface BatchAnalysisJobSnapshot {
  jobId: string;
  clientRequestId?: string;
  status: BatchAnalysisJobStatus;
  scope: BatchAnalysisScope;
  configId: string;
  language: string;
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
  concurrency: number;
  currentRepoFullName: string | null;
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
  lastError: string | null;
}

export interface ServerRepositoryRecord {
  id: number;
  name: string;
  full_name: string;
  description: string | null;
  language: string | null;
  stargazers_count: number;
  created_at: string | null;
  updated_at: string | null;
  pushed_at: string | null;
  topics: string[];
  ai_summary: string | null;
  custom_category: string | null;
  category_locked: boolean;
  category_edited_at?: string | null;
  analyzed_at?: string | null;
  analysis_reset_at?: string | null;
  license: string | null;
}

export interface ServerAIConfigRecord {
  id: string;
  name: string;
  apiType: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  customPrompt?: string;
  useCustomPrompt: boolean;
  concurrency: number;
  reasoningEffort: string | null;
}

export interface BatchAnalysisRuntimeDeps {
  fetchReadme?: (repo: ServerRepositoryRecord, githubToken: string | null, proxyConfig: ProxyConfig | null, signal: AbortSignal) => Promise<string>;
  invokeAi?: (
    aiConfig: ServerAIConfigRecord,
    messages: { system: string; user: string; temperature: number; maxTokens: number },
    proxyConfig: ProxyConfig | null,
    signal: AbortSignal,
  ) => Promise<string>;
  waitMs?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export class BatchAnalysisConflictError extends Error {
  readonly code = 'BATCH_ANALYSIS_ALREADY_RUNNING';
  readonly job: BatchAnalysisJobSnapshot;

  constructor(job: BatchAnalysisJobSnapshot) {
    super('A batch AI analysis job is already active for this profile');
    this.name = 'BatchAnalysisConflictError';
    this.job = job;
  }
}

export class BatchAnalysisValidationError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = 'BatchAnalysisValidationError';
    this.code = code;
    this.status = status;
  }
}

export class UpstreamRateLimitError extends Error {
  readonly status = 429;
  readonly retryAfterMs?: number;

  constructor(message: string, retryAfterMs?: number) {
    super(message);
    this.name = 'UpstreamRateLimitError';
    this.retryAfterMs = retryAfterMs;
  }
}

const VALID_PLATFORMS = ['mac', 'windows', 'linux', 'ios', 'android', 'docker', 'web', 'cli'];
const ANALYSIS_MAX_ATTEMPTS = 3;
const ANALYSIS_MAX_TOKENS = 4096;
const MAX_NETWORK_RETRIES = 3;
const RETRY_DELAY_BASE_MS = 1000;
const MAX_BACKOFF_DELAY_MS = 60000;
const MAX_RETRY_AFTER_MS = 30 * 60 * 1000;
const LANGUAGE_DIRECTIVES: Record<string, { englishName: string; nativeName: string }> = {
  ja: { englishName: 'Japanese', nativeName: '日本語' },
  ko: { englishName: 'Korean', nativeName: '한국어' },
  de: { englishName: 'German', nativeName: 'Deutsch' },
  fr: { englishName: 'French', nativeName: 'Français' },
  es: { englishName: 'Spanish', nativeName: 'Español' },
  'pt-BR': { englishName: 'Brazilian Portuguese', nativeName: 'Português (Brasil)' },
  ru: { englishName: 'Russian', nativeName: 'Русский' },
  'zh-TW': { englishName: 'Traditional Chinese', nativeName: '繁體中文' },
};

function createAbortError(): Error {
  const err = new Error('Batch analysis aborted');
  err.name = 'AbortError';
  return err;
}

export function isAbortLikeError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const name = (error as { name?: unknown }).name;
  return name === 'AbortError' || name === 'CanceledError';
}

function defaultWaitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(createAbortError());
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      reject(createAbortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function getOutputLanguageDirective(language: string): string {
  if (language === 'zh' || language === 'en') return '';
  const def = LANGUAGE_DIRECTIVES[language];
  if (!def) return '';
  return `IMPORTANT: Write ALL user-facing output in ${def.englishName} (${def.nativeName}). Keep code, identifiers, and technical terms in their original form.`;
}

function sanitizeForPrompt(content: string): string {
  // eslint-disable-next-line no-control-regex
  let sanitized = content.replace(/[\0-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
  sanitized = sanitized.replace(
    /([\uD800-\uDBFF][\uDC00-\uDFFF])|[\uD800-\uDBFF]|[\uDC00-\uDFFF]/g,
    (m, pair) => (pair ? m : ''),
  );
  return sanitized;
}

function formatHealthFacts(repo: ServerRepositoryRecord, language: string): string {
  const zh = language === 'zh';
  const toDate = (value?: string | null): string => {
    if (!value || !Number.isFinite(Date.parse(value))) return zh ? '未知' : 'unknown';
    return new Date(value).toISOString().slice(0, 10);
  };
  return [
    `${zh ? '创建时间' : 'Created'}: ${toDate(repo.created_at)} | ${zh ? '最近推送' : 'Last push'}: ${toDate(repo.pushed_at)}`,
    `License: ${repo.license || (zh ? '未声明' : 'none')}`,
  ].join('\n');
}

function buildCategoryHintsText(categories: BatchAnalysisCategoryInput[]): string {
  return categories
    .filter((cat) => cat.id !== 'all' && cat.isCustom && cat.name)
    .map((cat) => {
      const keywords = (cat.keywords || []).map((k) => k.trim()).filter(Boolean);
      const kwText = keywords.length > 0 ? keywords.join(',') : `(no keywords, match by name: ${cat.name})`;
      return `${cat.name}（${kwText}）`;
    })
    .join('\n');
}

function createAnalysisMessages(
  repo: ServerRepositoryRecord,
  readmeContent: string,
  aiConfig: ServerAIConfigRecord,
  language: string,
  categories: BatchAnalysisCategoryInput[],
): { system: string; user: string } {
  const categoryNames = categories.filter((c) => c.id !== 'all' && c.name).map((c) => c.name);
  const categoryHints = buildCategoryHintsText(categories);
  const zh = language === 'zh';
  const repoInfo = `
${zh ? '仓库名称' : 'Repository Name'}: ${repo.full_name}
${zh ? '描述' : 'Description'}: ${sanitizeForPrompt(repo.description || (zh ? '无描述' : 'No description'))}
${zh ? '编程语言' : 'Programming Language'}: ${repo.language || (zh ? '未知' : 'Unknown')}
${zh ? 'Star数' : 'Stars'}: ${repo.stargazers_count}
${zh ? '主题标签' : 'Topics'}: ${repo.topics.join(', ') || (zh ? '无' : 'None')}
${zh ? '客观事实（中性，不代表质量结论）' : 'Objective facts (neutral, not a quality verdict)'}:
${sanitizeForPrompt(formatHealthFacts(repo, language))}

${zh ? 'README内容 (前2000字符)' : 'README Content (first 2000 characters)'}:
${sanitizeForPrompt(readmeContent.slice(0, 2000))}
  `.trim();

  const outputLanguageDirective = getOutputLanguageDirective(language);
  const system = zh
    ? '你是一个专业的GitHub仓库分析助手。请严格按照用户指定的语言进行分析，无论原始内容是什么语言。请用中文简洁地分析仓库，提供实用的概述、分类标签和支持的平台类型。只输出合法JSON，不要输出思考过程、Markdown、代码块标记或任何额外文本。summary字段只能描述仓库功能，不得复述提示词、输出格式或“只输出JSON”等要求。'
    : 'You are a professional GitHub repository analysis assistant. Analyze repositories concisely, providing practical overviews, category tags, and supported platform types. Only output valid JSON. Do not output thinking process, Markdown, code block markers, or any extra text. The summary field must describe repository functionality only; never restate the prompt, output format, or JSON-only requirements.'
      + (outputLanguageDirective ? `\n\n${outputLanguageDirective}` : '');

  if (aiConfig.useCustomPrompt && aiConfig.customPrompt) {
    const categoriesInfo = categoryNames.length > 0
      ? `\n\n${zh ? '可用的应用分类' : 'Available Application Categories'}: ${categoryNames.join(', ')}`
      : '';
    let customPrompt = aiConfig.customPrompt
      .replace(/\{REPO_INFO\}/g, repoInfo)
      .replace(/\{CATEGORIES_INFO\}/g, categoriesInfo)
      .replace(/\{LANGUAGE\}/g, language);
    const sanitizedHints = sanitizeForPrompt(categoryHints);
    if (customPrompt.includes('{CATEGORIES_HINT}')) {
      customPrompt = customPrompt.replace(/\{CATEGORIES_HINT\}/g, sanitizedHints);
    } else if (sanitizedHints) {
      customPrompt = `${customPrompt.trim()}\n\n${zh ? '自定义分类提示：\n' : 'Custom category hints:\n'}${sanitizedHints}`;
    }
    const user = outputLanguageDirective ? `${customPrompt.trim()}\n\n${outputLanguageDirective}` : customPrompt;
    return { system, user };
  }

  if (zh) {
    const categoriesLine = categoryNames.length > 0
      ? `\n可用分类（tags 请优先从中选择）：${categoryNames.join(', ')}`
      : '';
    const hintLine = categoryHints
      ? `\n\n自定义分类提示：以下是用户自定义的分类及其关键词。当仓库的名称、描述、Topics 或 README 明显与某个自定义分类的关键词相关时，请务必把该自定义分类名作为 tags 之一（仍保持中文，3-5个）。\n${sanitizeForPrompt(categoryHints)}`
      : '';
    const user = `
请分析以下GitHub仓库信息，并只输出合法JSON对象。不要输出思考过程、Markdown、代码块标记、解释或任何额外文本。

要求：
- summary：中文概述，说明仓库的主要功能和用途，不超过50字。
  禁止出现“我们被要求”“只输出JSON”“根据仓库信息”“summary/tags/platforms”等提示词复述。
- tags：3-5个中文应用类型标签${categoryNames.length > 0 ? '，请优先从上方的可用分类中选择' : '，类似应用商店的分类，如：开发工具、Web应用、移动应用、数据库、AI工具等'}。${categoriesLine}${hintLine}
- platforms：只能从 ["mac","windows","linux","ios","android","docker","web","cli"] 中选择；无法判断则为 []。

输出格式：
{
  "summary": "中文概述",
  "tags": ["标签1", "标签2", "标签3"],
  "platforms": ["web", "cli"]
}

平台线索：
Dockerfile/docker-compose=docker；CLI/命令行/终端=cli；浏览器/前端/API=web；iOS/Swift/Xcode=ios；Android/Kotlin/Gradle=android；macOS/Homebrew=mac；Windows/.exe/MSI=windows；Linux/systemd/apt=linux。

仓库信息：
${repoInfo}
    `.trim();
    return { system, user };
  }

  const categoriesLine = categoryNames.length > 0
    ? `\nAvailable categories (tags should prioritize these): ${categoryNames.join(', ')}`
    : '';
  const hintLine = categoryHints
    ? `\n\nCustom category hint: The following are user-defined custom categories with their keywords. When the repository keywords, description, Topics, or README clearly relate to these keywords, include the custom category name as-is in tags (3-5 tags total).\n${sanitizeForPrompt(categoryHints)}`
    : '';
  const user = `
Please analyze the following GitHub repository information and only output a valid JSON object. Do not output thinking process, Markdown, code block markers, explanations, or any extra text.

Requirements:
- summary: A concise overview explaining the main functionality and purpose, no more than 50 words.
  Do not include prompt restatements such as "asked to", "only output JSON", "based on repository information", or "summary/tags/platforms".
- tags: 3-5 application type tags${categoryNames.length > 0 ? ', please prioritize from the available categories above' : ', similar to app store categories such as: development tools, web apps, mobile apps, database, AI tools, etc.'}.${categoriesLine}${hintLine}
- platforms: Must only choose from ["mac","windows","linux","ios","android","docker","web","cli"]; use [] if unable to determine.

Output format:
{
  "summary": "overview",
  "tags": ["tag1", "tag2", "tag3"],
  "platforms": ["web", "cli"]
}

Platform hints:
Dockerfile/docker-compose=docker; CLI/command-line/terminal=cli; browser/frontend/API=web; iOS/Swift/Xcode=ios; Android/Kotlin/Gradle=android; macOS/Homebrew=mac; Windows/.exe/MSI=windows; Linux/systemd/apt=linux.

Repository information:
${repoInfo}${outputLanguageDirective ? `\n\n${outputLanguageDirective}` : ''}
  `.trim();
  return { system, user };
}

function createAnalysisRetryPrompt(originalPrompt: string, previousContent: string, invalidReason: string, language: string): string {
  const previousOutput = sanitizeForPrompt(previousContent).slice(0, 1200);
  if (language === 'zh') {
    return `
上一次 AI 输出不符合要求，原因：${invalidReason}

请基于同一仓库信息重新生成结果。必须只输出一个合法 JSON 对象，不要 Markdown、代码块、解释或任何额外文本。

强制要求：
- summary 必须是仓库功能和用途的中文概述，不超过50字。
- summary 禁止复述提示词、输出格式、字段名或“只输出JSON”等要求。
- tags 必须是字符串数组。
- platforms 只能从 ["mac","windows","linux","ios","android","docker","web","cli"] 中选择。

原始分析任务：
${originalPrompt}

上一次错误输出（仅用于纠错，不要复述）：
${previousOutput}
    `.trim();
  }

  return `
The previous AI output did not meet the requirements. Reason: ${invalidReason}

Regenerate the result for the same repository information. Output exactly one valid JSON object. Do not output Markdown, code fences, explanations, or any extra text.

Mandatory requirements:
- summary must describe the repository functionality and purpose in no more than 50 words.
- summary must not restate the prompt, output format, field names, or JSON-only requirements.
- tags must be a string array.
- platforms must only use ["mac","windows","linux","ios","android","docker","web","cli"].

Original analysis task:
${originalPrompt}

Previous invalid output for correction only. Do not restate it:
${previousOutput}
  `.trim();
}

const PROMPT_RESTATEMENT_PATTERNS: RegExp[] = [
  /^(?:我们|我)被要求(?:只?输出|分析|评估|总结|概述|介绍|提供|生成|返回)/i,
  /^(?:根据|按照|基于)(?:给定的?)?(?:要求|提示|指示|任务|prompt|instruction)[，,。.\s]/i,
  /^(?:根据|按照|基于)(?:给定的?)?(?:仓库|项目|repo|repository)(?:信息|描述)?[，,。.\s]*(?:需要|应|要)?(?:提供|输出|生成|返回)(?:\s*summary|\s*摘要|\s*tags?|\s*platforms?)/i,
  /(?:^|[。！？.!?]\s*)(?:只输出|输出)\s*(?:一个)?(?:合法)?\s*JSON(?:对象)?(?:[，,。.!?]|$)/i,
  /(?:不要|不应|不能)(?:输出)?(?:任何)?(?:思考过程|Markdown|代码块|解释|额外文本)/i,
  /\bsummary\b[、,，/\s]*(?:tags?)[、,，/\s]*(?:和|与|and)?\s*platforms?\b/i,
  /^(?:I|we)\s*(?:(?:have been|was|were|am)\s*)?(?:asked|instructed|told|requested)\b/i,
  /^(?:based|according)\s+(?:on|to)\s+(?:the\s+)?(?:request|prompt|instruction|task)[.,:;\s]/i,
  /(?:^|[.!?]\s*)(?:only\s+output|output\s+only)\s+(?:one\s+)?(?:valid\s+)?json(?:\s+object)?(?:[.,!?]|$)/i,
  /(?:do\s+not|don't)\s+output\s+(?:any\s+)?(?:thinking|markdown|code\s+block|explanation|extra\s+text)/i,
  /^(?:here|this)\s+(?:is|are)\s+(?:the|my|a)\s+(?:analysis|summary|result|overview)[.,:;\s]/i,
];

function sanitizeSummary(raw: string): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^["'“”]+|["'“”]+$/g, '').trim();
  if (cleaned.length < 3) return null;
  if (/^[\s.,;:!?，。；：！？、]+$/.test(cleaned)) return null;
  if (PROMPT_RESTATEMENT_PATTERNS.some((p) => p.test(cleaned))) return null;
  return cleaned;
}

function extractFirstJsonObject(content: string): Record<string, unknown> | null {
  const withoutThink = content
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/gi, '');
  const trimmed = withoutThink.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch { /* fall through to balanced scan */ }
  }

  const start = withoutThink.indexOf('{');
  if (start === -1) return null;
  let inString = false;
  let escaped = false;
  let depth = 0;

  for (let i = start; i < withoutThink.length; i++) {
    const ch = withoutThink[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === '{') depth++;
    if (ch === '}') {
      depth--;
      if (depth === 0) {
        try {
          const parsed = JSON.parse(withoutThink.slice(start, i + 1)) as unknown;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
          }
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

export function parseRepositoryAIResponse(
  content: string,
  language: string,
): { isValid: boolean; summary: string; tags: string[]; platforms: string[]; invalidReason?: string } {
  const cleaned = content
    .trim()
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/gi, '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const parsed = extractFirstJsonObject(cleaned);
  if (!parsed) {
    return {
      isValid: false,
      summary: '',
      tags: [],
      platforms: [],
      invalidReason: language === 'zh' ? '未返回合法JSON对象' : 'No valid JSON object returned',
    };
  }

  const rawSummary = typeof parsed.summary === 'string' ? parsed.summary.trim() : '';
  const summary = sanitizeSummary(rawSummary);
  const tags = Array.isArray(parsed.tags)
    ? parsed.tags.filter((v): v is string => typeof v === 'string').slice(0, 5)
    : [];
  const platforms = Array.isArray(parsed.platforms)
    ? Array.from(
        new Set(
          parsed.platforms
            .filter((v): v is string => typeof v === 'string')
            .map((v) => v.trim().toLowerCase())
            .filter((v) => VALID_PLATFORMS.includes(v)),
        ),
      ).slice(0, 8)
    : [];

  if (!summary) {
    return {
      isValid: false,
      summary: '',
      tags,
      platforms,
      invalidReason: rawSummary
        ? (language === 'zh' ? 'summary包含提示词复述或不是仓库概述' : 'summary contains prompt restatement or is not a repository overview')
        : (language === 'zh' ? 'summary缺失或为空' : 'summary is missing or empty'),
    };
  }

  return { isValid: true, summary, tags, platforms };
}

export function resolveServerCategoryAssignment(
  repo: Pick<ServerRepositoryRecord, 'name' | 'full_name' | 'description' | 'language' | 'topics' | 'ai_summary' | 'custom_category' | 'category_locked'>,
  aiTags: string[],
  categories: BatchAnalysisCategoryInput[],
): string | undefined {
  if (repo.category_locked && repo.custom_category) {
    return repo.custom_category;
  }
  if (repo.custom_category === '') {
    return '';
  }

  const normalizedTags = aiTags.map((t) => t.trim()).filter(Boolean);
  const customCategories = categories.filter((c) => c.id !== 'all' && c.isCustom && c.name);
  if (customCategories.length === 0) return undefined;

  if (normalizedTags.length > 0) {
    const tagMatch = customCategories.find((cat) => {
      const catLower = cat.name.toLowerCase();
      const keywords = (cat.keywords || []).map((k) => k.trim().toLowerCase()).filter(Boolean);
      return normalizedTags.some((tag) => {
        const tagLower = tag.toLowerCase();
        return catLower === tagLower
          || catLower.includes(tagLower)
          || tagLower.includes(catLower)
          || keywords.some((kw) => tagLower.includes(kw));
      });
    });
    if (tagMatch) return tagMatch.name;
  }

  const repoText = [
    repo.name,
    repo.full_name,
    repo.description || '',
    repo.language || '',
    ...repo.topics,
    repo.ai_summary || '',
  ].join(' ').toLowerCase();

  const metaMatch = customCategories.find((cat) => {
    const keywords = (cat.keywords || []).map((k) => k.trim().toLowerCase()).filter(Boolean);
    if (keywords.length > 0) {
      return keywords.some((kw) => repoText.includes(kw));
    }
    return repoText.includes(cat.name.toLowerCase());
  });
  return metaMatch?.name;
}

export function parseRetryAfterHeaderMs(headers: Record<string, string> | undefined): number | undefined {
  if (!headers) return undefined;
  const lowered: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    lowered[k.toLowerCase()] = v;
  }
  const msHeader = lowered['retry-after-ms'];
  if (msHeader) {
    const ms = Number(msHeader.trim());
    if (Number.isFinite(ms) && ms >= 0) return Math.min(MAX_RETRY_AFTER_MS, ms);
  }
  const retryAfter = lowered['retry-after'];
  if (!retryAfter) return undefined;
  const trimmed = retryAfter.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.round(Number(trimmed) * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, dateMs - Date.now()));
  }
  return undefined;
}

export class RateLimitCoordinator {
  private readonly requestsPerMinute: number;
  private readonly requestTimestamps: number[] = [];
  private cooldownUntil = 0;

  constructor(requestsPerMinute = 0) {
    this.requestsPerMinute = Math.max(0, requestsPerMinute);
  }

  notifyRateLimit(retryAfterMs?: number, baseDelayMs = RETRY_DELAY_BASE_MS): void {
    const cappedBackoff = Math.min(MAX_BACKOFF_DELAY_MS, Math.max(0, baseDelayMs));
    const cappedRetryAfter = retryAfterMs !== undefined && Number.isFinite(retryAfterMs)
      ? Math.min(MAX_RETRY_AFTER_MS, Math.max(0, retryAfterMs))
      : 0;
    const delayMs = Math.max(cappedBackoff, cappedRetryAfter);
    const candidate = Date.now() + delayMs;
    if (candidate > this.cooldownUntil) {
      this.cooldownUntil = candidate;
    }
  }

  getCooldownRemainingMs(): number {
    return Math.max(0, this.cooldownUntil - Date.now());
  }

  async acquire(waitFn: (ms: number, signal: AbortSignal) => Promise<void>, signal: AbortSignal): Promise<void> {
    while (true) {
      if (signal.aborted) throw createAbortError();

      const cooldown = this.getCooldownRemainingMs();
      if (cooldown > 0) {
        await waitFn(cooldown, signal);
        continue;
      }

      if (this.requestsPerMinute > 0) {
        const now = Date.now();
        while (this.requestTimestamps.length > 0 && now - this.requestTimestamps[0] >= 60000) {
          this.requestTimestamps.shift();
        }
        if (this.requestTimestamps.length >= this.requestsPerMinute) {
          const waitDuration = Math.max(50, 60000 - (now - this.requestTimestamps[0]) + 10);
          await waitFn(waitDuration, signal);
          continue;
        }
        this.requestTimestamps.push(now);
      }

      return;
    }
  }
}

function loadProxyConfigFromDb(db: Database.Database): ProxyConfig | null {
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get('proxy_config') as { value: string } | undefined;
    if (!row?.value) return null;
    const parsed = JSON.parse(row.value) as ProxyConfig & { password_encrypted?: string };
    if (parsed && parsed.enabled && parsed.host && parsed.port) {
      if (parsed.password_encrypted) {
        parsed.password = decrypt(parsed.password_encrypted, config.encryptionKey);
        delete parsed.password_encrypted;
      }
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function loadGithubTokenFromDb(db: Database.Database): string | null {
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get('github_token') as { value: string | null } | undefined;
    if (!row?.value) return null;
    return decrypt(row.value, config.encryptionKey);
  } catch {
    return null;
  }
}

function parseJsonStringArray(value: unknown): string[] {
  if (typeof value !== 'string' || !value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

export async function defaultFetchReadme(
  repo: ServerRepositoryRecord,
  githubToken: string | null,
  proxyConfig: ProxyConfig | null,
  signal: AbortSignal,
): Promise<string> {
  const [owner, repoName] = repo.full_name.split('/');
  if (!owner || !repoName) return '';
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/readme`;
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github.v3+json',
    'User-Agent': 'GithubStarsManager-Server',
  };
  if (githubToken) {
    headers.Authorization = `Bearer ${githubToken}`;
  }

  const response = await proxyRequest({
    url,
    method: 'GET',
    headers,
    timeout: 20000,
    proxyConfig,
    signal,
  });

  if (signal.aborted || response.aborted) {
    throw createAbortError();
  }
  if (response.status !== 200 || !response.data || typeof response.data !== 'object') {
    return '';
  }
  const payload = response.data as { content?: unknown; encoding?: unknown };
  if (typeof payload.content !== 'string' || !payload.content) return '';
  if (payload.encoding === 'base64') {
    try {
      return Buffer.from(payload.content, 'base64').toString('utf8');
    } catch {
      return '';
    }
  }
  return payload.content;
}

function extractAiResponseText(apiType: string, model: string, data: unknown): string {
  if (!data || typeof data !== 'object') {
    throw new Error('No content received from AI service');
  }
  const obj = data as Record<string, unknown>;
  const rawErr = obj.error;
  if (rawErr !== undefined && rawErr !== null && rawErr !== false && rawErr !== '') {
    let inspectText = '';
    let is429Status = false;
    if (typeof rawErr === 'string') {
      inspectText = rawErr;
    } else if (typeof rawErr === 'object') {
      const gwErr = rawErr as { message?: unknown; code?: unknown; status?: unknown; type?: unknown };
      is429Status = gwErr.status === 429 || gwErr.code === 429 || gwErr.code === '429';
      inspectText = [gwErr.message, gwErr.code, gwErr.type]
        .filter((v): v is string => typeof v === 'string')
        .join(' ');
    }
    if (is429Status || /rate.?limit|too.?many.?requests|\b429\b/i.test(inspectText)) {
      throw new UpstreamRateLimitError('AI API rate limited (upstream error)');
    }
    throw new Error('AI service returned an error response');
  }

  if (apiType === 'openai-responses') {
    if (typeof obj.output_text === 'string' && obj.output_text) return obj.output_text;
    if (Array.isArray(obj.output)) {
      const text = obj.output
        .flatMap((item) => (item && typeof item === 'object' && Array.isArray((item as { content?: unknown }).content))
          ? (item as { content: Array<{ text?: string }> }).content
          : [])
        .map((part) => (typeof part?.text === 'string' ? part.text : ''))
        .join('');
      if (text) return text;
    }
  } else if (apiType === 'claude') {
    if (Array.isArray(obj.content)) {
      const text = obj.content
        .map((b) => (b && typeof b === 'object' && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string'
          ? (b as { text: string }).text
          : ''))
        .join('');
      if (text) return text;
    }
  } else if (apiType === 'gemini') {
    const candidates = obj.candidates as Array<{ content?: { parts?: Array<{ text?: string }> } }> | undefined;
    const text = candidates?.[0]?.content?.parts?.map((p) => p?.text || '').join('') || '';
    if (text) return text;
  } else {
    const choices = obj.choices as Array<{ message?: { content?: string; reasoning_content?: string } }> | undefined;
    const msg = choices?.[0]?.message;
    if (typeof msg?.content === 'string' && msg.content) return msg.content;
    if (model.trim() === 'deepseek-reasoner' && typeof msg?.reasoning_content === 'string' && msg.reasoning_content) {
      return msg.reasoning_content;
    }
  }

  throw new Error('No content received from AI service');
}

export async function defaultInvokeAi(
  aiConfig: ServerAIConfigRecord,
  messages: { system: string; user: string; temperature: number; maxTokens: number },
  proxyConfig: ProxyConfig | null,
  signal: AbortSignal,
): Promise<string> {
  const { apiType, baseUrl, apiKey, model, reasoningEffort } = aiConfig;
  const isDeepSeekReasoner = model.trim() === 'deepseek-reasoner';
  let requestBody: Record<string, unknown>;

  if (apiType === 'openai-responses') {
    requestBody = {
      model,
      input: [
        { role: 'system', content: messages.system },
        { role: 'user', content: messages.user },
      ],
      temperature: messages.temperature,
      max_output_tokens: messages.maxTokens,
    };
  } else if (isOpenAiStyleApiType(apiType)) {
    const isGpt5 = /^gpt-5(?:$|-|\.)/i.test(model.trim());
    requestBody = {
      model,
      messages: [
        { role: 'system', content: messages.system },
        { role: 'user', content: messages.user },
      ],
      ...(isGpt5
        ? { max_completion_tokens: messages.maxTokens }
        : { max_tokens: messages.maxTokens }),
      ...(!isDeepSeekReasoner && !isGpt5 ? { temperature: messages.temperature } : {}),
    };
  } else if (apiType === 'claude') {
    requestBody = {
      model,
      ...(messages.system.trim() ? { system: messages.system } : {}),
      messages: [{ role: 'user', content: messages.user }],
      temperature: messages.temperature,
      max_tokens: messages.maxTokens,
    };
  } else {
    const prompt = messages.system ? `${messages.system}\n\n${messages.user}` : messages.user;
    requestBody = {
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: messages.temperature,
        maxOutputTokens: messages.maxTokens,
      },
    };
  }

  const { targetUrl, headers, effectiveRequestBody, timeout } = buildAiRequestTarget({
    apiType,
    baseUrl,
    apiKey,
    model,
    reasoningEffort,
    requestBody,
  });

  const result = await proxyRequest({
    url: targetUrl,
    method: 'POST',
    headers,
    body: effectiveRequestBody,
    timeout,
    proxyConfig,
    allowPrivate: true,
    signal,
  });

  if (signal.aborted || result.aborted) {
    throw createAbortError();
  }

  if (result.status === 429) {
    const retryAfterMs = parseRetryAfterHeaderMs(result.headers);
    throw new UpstreamRateLimitError(`AI API rate limited (429)`, retryAfterMs);
  }
  if (result.status < 200 || result.status >= 300) {
    throw new Error(`AI API error: HTTP ${result.status}`);
  }

  return extractAiResponseText(apiType, model, result.data);
}

interface InternalJob {
  snapshot: BatchAnalysisJobSnapshot;
  profileId: string;
  abortController: AbortController;
  paused: boolean;
  userStopped: boolean;
  pauseWaiters: Array<() => void>;
  completionPromise?: Promise<void>;
}

const jobsByProfile = new Map<string, InternalJob>();
let shuttingDown = false;

function normalizeProfileKey(profileId?: string | null): string {
  if (!profileId || profileId === 'default') return 'default';
  return profileId;
}

function cloneSnapshot(snapshot: BatchAnalysisJobSnapshot): BatchAnalysisJobSnapshot {
  return { ...snapshot };
}

function wakePauseWaiters(job: InternalJob): void {
  const waiters = job.pauseWaiters.splice(0, job.pauseWaiters.length);
  for (const resolve of waiters) {
    resolve();
  }
}

async function waitWhilePaused(job: InternalJob): Promise<void> {
  while (job.paused && !job.abortController.signal.aborted) {
    await new Promise<void>((resolve) => {
      job.pauseWaiters.push(resolve);
    });
  }
  if (job.abortController.signal.aborted) {
    throw createAbortError();
  }
}

export function getCurrentBatchAnalysisJob(profileId?: string | null): BatchAnalysisJobSnapshot | null {
  const key = normalizeProfileKey(profileId);
  const job = jobsByProfile.get(key);
  return job ? cloneSnapshot(job.snapshot) : null;
}

export function pauseBatchAnalysisJob(jobId: string, profileId?: string | null): BatchAnalysisJobSnapshot | null {
  const key = normalizeProfileKey(profileId);
  const job = jobsByProfile.get(key);
  if (!job || job.snapshot.jobId !== jobId) return null;
  if (job.snapshot.status === 'running') {
    job.paused = true;
    job.snapshot.status = 'paused';
    job.snapshot.updatedAt = new Date().toISOString();
  }
  return cloneSnapshot(job.snapshot);
}

export function resumeBatchAnalysisJob(jobId: string, profileId?: string | null): BatchAnalysisJobSnapshot | null {
  const key = normalizeProfileKey(profileId);
  const job = jobsByProfile.get(key);
  if (!job || job.snapshot.jobId !== jobId) return null;
  if (job.snapshot.status === 'paused') {
    job.paused = false;
    job.snapshot.status = 'running';
    job.snapshot.updatedAt = new Date().toISOString();
    wakePauseWaiters(job);
  }
  return cloneSnapshot(job.snapshot);
}

export function stopBatchAnalysisJob(jobId: string, profileId?: string | null): BatchAnalysisJobSnapshot | null {
  const key = normalizeProfileKey(profileId);
  const job = jobsByProfile.get(key);
  if (!job || job.snapshot.jobId !== jobId) return null;
  if (job.snapshot.status === 'running' || job.snapshot.status === 'paused') {
    job.paused = false;
    job.userStopped = true;
    job.snapshot.status = 'stopped';
    job.snapshot.currentRepoFullName = null;
    job.snapshot.finishedAt = new Date().toISOString();
    job.snapshot.updatedAt = job.snapshot.finishedAt;
    job.abortController.abort();
    wakePauseWaiters(job);
  }
  return cloneSnapshot(job.snapshot);
}

export function stopAllBatchAnalysisJobs(): void {
  for (const job of jobsByProfile.values()) {
    if (job.snapshot.status === 'running' || job.snapshot.status === 'paused') {
      job.paused = false;
      job.userStopped = true;
      job.snapshot.status = 'stopped';
      job.snapshot.currentRepoFullName = null;
      job.snapshot.finishedAt = new Date().toISOString();
      job.snapshot.updatedAt = job.snapshot.finishedAt;
      job.abortController.abort();
      wakePauseWaiters(job);
    }
  }
}

export function isBatchAnalysisShuttingDown(): boolean {
  return shuttingDown;
}

export function beginBatchAnalysisShutdown(): void {
  shuttingDown = true;
  stopAllBatchAnalysisJobs();
}

export async function waitForActiveBatchAnalysisJobs(timeoutMs = 2000): Promise<void> {
  const pending = Array.from(jobsByProfile.values())
    .map((job) => job.completionPromise)
    .filter((p): p is Promise<void> => Boolean(p));
  if (pending.length === 0) return;

  await Promise.race([
    Promise.allSettled(pending).then(() => undefined),
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, Math.max(0, timeoutMs));
      timer.unref?.();
    }),
  ]);
}

export function resetBatchAnalysisJobsForTest(): void {
  stopAllBatchAnalysisJobs();
  jobsByProfile.clear();
  shuttingDown = false;
}

export function startBatchAnalysisJob(
  input: StartBatchAnalysisInput,
  profileId?: string | null,
  deps: BatchAnalysisRuntimeDeps = {},
): BatchAnalysisJobSnapshot {
  if (shuttingDown) {
    throw new BatchAnalysisValidationError('SERVER_SHUTTING_DOWN', 'Server is shutting down', 503);
  }

  const profileKey = normalizeProfileKey(profileId);
  const existing = jobsByProfile.get(profileKey);
  if (existing && (existing.snapshot.status === 'running' || existing.snapshot.status === 'paused')) {
    throw new BatchAnalysisConflictError(cloneSnapshot(existing.snapshot));
  }

  const uniqueIds = Array.from(
    new Set(
      (input.repositoryIds || []).filter((id): id is number => Number.isInteger(id) && id > 0),
    ),
  );
  if (uniqueIds.length === 0) {
    throw new BatchAnalysisValidationError('INVALID_REPOSITORY_IDS', 'repositoryIds must be a non-empty positive integer array');
  }
  if (!input.configId || typeof input.configId !== 'string') {
    throw new BatchAnalysisValidationError('CONFIG_ID_REQUIRED', 'configId is required');
  }

  let clientRequestId: string | undefined;
  if (input.clientRequestId !== undefined) {
    if (typeof input.clientRequestId !== 'string') {
      throw new BatchAnalysisValidationError('INVALID_CLIENT_REQUEST_ID', 'clientRequestId must be a string');
    }
    const trimmedClientRequestId = input.clientRequestId.trim();
    if (trimmedClientRequestId.length > 128) {
      throw new BatchAnalysisValidationError('INVALID_CLIENT_REQUEST_ID', 'clientRequestId must be at most 128 characters');
    }
    if (trimmedClientRequestId.length > 0) {
      clientRequestId = trimmedClientRequestId;
    }
  }

  const language = typeof input.language === 'string' && input.language.trim() ? input.language.trim() : 'zh';
  const scope: BatchAnalysisScope = input.scope || 'all';
  const categories = Array.isArray(input.categories) ? input.categories : [];

  const loaded = runWithProfileDb(profileKey, () => {
    const db = getDb();
    const aiRow = db.prepare('SELECT * FROM ai_configs WHERE id = ?').get(input.configId) as Record<string, unknown> | undefined;
    if (!aiRow) {
      throw new BatchAnalysisValidationError('AI_CONFIG_NOT_FOUND', 'AI config not found', 404);
    }
    let decryptedKey: string;
    try {
      decryptedKey = decrypt(aiRow.api_key_encrypted as string, config.encryptionKey);
    } catch {
      throw new BatchAnalysisValidationError('AI_KEY_DECRYPT_FAILED', 'AI API key could not be decrypted', 400);
    }
    if (!decryptedKey || !aiRow.base_url || !aiRow.model) {
      throw new BatchAnalysisValidationError('AI_CONFIG_INCOMPLETE', 'AI config is incomplete', 400);
    }

    const aiConfig: ServerAIConfigRecord = {
      id: aiRow.id as string,
      name: (aiRow.name as string) || '',
      apiType: (aiRow.api_type as string) || 'openai',
      baseUrl: aiRow.base_url as string,
      apiKey: decryptedKey,
      model: aiRow.model as string,
      customPrompt: (aiRow.custom_prompt as string | null) ?? undefined,
      useCustomPrompt: Boolean(aiRow.use_custom_prompt),
      concurrency: Number(aiRow.concurrency) || 3,
      reasoningEffort: normalizeReasoningEffort(aiRow.reasoning_effort),
    };

    const placeholders = uniqueIds.map(() => '?').join(', ');
    const rows = db
      .prepare(`SELECT * FROM repositories WHERE id IN (${placeholders})`)
      .all(...uniqueIds) as Array<Record<string, unknown>>;

    const byId = new Map<number, ServerRepositoryRecord>();
    for (const row of rows) {
      byId.set(Number(row.id), {
        id: Number(row.id),
        name: String(row.name || ''),
        full_name: String(row.full_name || ''),
        description: (row.description as string | null) ?? null,
        language: (row.language as string | null) ?? null,
        stargazers_count: Number(row.stargazers_count) || 0,
        created_at: (row.created_at as string | null) ?? null,
        updated_at: (row.updated_at as string | null) ?? null,
        pushed_at: (row.pushed_at as string | null) ?? null,
        topics: parseJsonStringArray(row.topics),
        ai_summary: (row.ai_summary as string | null) ?? null,
        custom_category: (row.custom_category as string | null) ?? null,
        category_locked: Boolean(row.category_locked),
        category_edited_at: (row.category_edited_at as string | null) ?? null,
        analyzed_at: (row.analyzed_at as string | null) ?? null,
        analysis_reset_at: (row.analysis_reset_at as string | null) ?? null,
        license: (row.license as string | null) ?? null,
      });
    }

    const repositories = uniqueIds
      .map((id) => byId.get(id))
      .filter((r): r is ServerRepositoryRecord => Boolean(r));

    if (repositories.length === 0) {
      throw new BatchAnalysisValidationError('NO_MATCHING_REPOSITORIES', 'No matching repositories found in backend database', 400);
    }

    return {
      aiConfig,
      repositories,
      githubToken: loadGithubTokenFromDb(db),
      proxyConfig: loadProxyConfigFromDb(db),
    };
  });

  const concurrency = Math.min(10, Math.max(1, Number(input.concurrency) || loaded.aiConfig.concurrency || 3));
  const now = new Date().toISOString();
  const job: InternalJob = {
    snapshot: {
      jobId: crypto.randomUUID(),
      ...(clientRequestId ? { clientRequestId } : {}),
      status: 'running',
      scope,
      configId: loaded.aiConfig.id,
      language,
      total: loaded.repositories.length,
      completed: 0,
      succeeded: 0,
      failed: 0,
      concurrency,
      currentRepoFullName: null,
      startedAt: now,
      updatedAt: now,
      finishedAt: null,
      lastError: null,
    },
    profileId: profileKey,
    abortController: new AbortController(),
    paused: false,
    userStopped: false,
    pauseWaiters: [],
  };

  let acquiredProfileRef = false;
  if (profileKey !== 'default') {
    acquireProfileDb(profileKey);
    acquiredProfileRef = true;
  }

  try {
    jobsByProfile.set(profileKey, job);

    const limiter = new RateLimitCoordinator(input.requestsPerMinute || 0);
    const fetchReadme = deps.fetchReadme || defaultFetchReadme;
    const invokeAi = deps.invokeAi || defaultInvokeAi;
    const waitMs = deps.waitMs || defaultWaitAbortable;

    job.completionPromise = runBatchWorkers(
      job,
      loaded.repositories,
      loaded.aiConfig,
      loaded.githubToken,
      loaded.proxyConfig,
      categories,
      limiter,
      fetchReadme,
      invokeAi,
      waitMs,
      acquiredProfileRef,
    );
  } catch (err) {
    if (acquiredProfileRef) {
      releaseProfileDb(profileKey);
    }
    throw err;
  }

  return cloneSnapshot(job.snapshot);
}

async function analyzeOneRepository(
  repo: ServerRepositoryRecord,
  aiConfig: ServerAIConfigRecord,
  githubToken: string | null,
  proxyConfig: ProxyConfig | null,
  language: string,
  categories: BatchAnalysisCategoryInput[],
  limiter: RateLimitCoordinator,
  fetchReadme: NonNullable<BatchAnalysisRuntimeDeps['fetchReadme']>,
  invokeAi: NonNullable<BatchAnalysisRuntimeDeps['invokeAi']>,
  waitMs: NonNullable<BatchAnalysisRuntimeDeps['waitMs']>,
  waitIfPaused: () => Promise<void>,
  signal: AbortSignal,
): Promise<{ summary: string; tags: string[]; platforms: string[] }> {
  await waitIfPaused();
  if (signal.aborted) throw createAbortError();

  const readmeContent = await fetchReadme(repo, githubToken, proxyConfig, signal).catch((err) => {
    if (signal.aborted || isAbortLikeError(err)) throw createAbortError();
    return '';
  });

  const baseMessages = createAnalysisMessages(repo, readmeContent, aiConfig, language, categories);
  let lastContent = '';
  let lastInvalidReason = '';

  for (let attempt = 1; attempt <= ANALYSIS_MAX_ATTEMPTS; attempt++) {
    const userPrompt = attempt === 1
      ? baseMessages.user
      : createAnalysisRetryPrompt(baseMessages.user, lastContent, lastInvalidReason, language);

    const content = await invokeWithRetries(
      () => invokeAi(aiConfig, {
        system: baseMessages.system,
        user: userPrompt,
        temperature: attempt === 1 ? 0.3 : 0.1,
        maxTokens: ANALYSIS_MAX_TOKENS,
      }, proxyConfig, signal),
      limiter,
      waitMs,
      waitIfPaused,
      signal,
    );

    const parsed = parseRepositoryAIResponse(content, language);
    if (parsed.isValid) {
      return {
        summary: parsed.summary,
        tags: parsed.tags,
        platforms: parsed.platforms,
      };
    }

    lastContent = content;
    lastInvalidReason = parsed.invalidReason || 'Invalid AI response format';
  }

  throw new Error(`AI response invalid after ${ANALYSIS_MAX_ATTEMPTS} attempts: ${lastInvalidReason}`);
}

async function invokeWithRetries(
  fn: () => Promise<string>,
  limiter: RateLimitCoordinator,
  waitMs: (ms: number, signal: AbortSignal) => Promise<void>,
  waitIfPaused: () => Promise<void>,
  signal: AbortSignal,
): Promise<string> {
  let lastError: unknown;
  for (let retry = 0; retry <= MAX_NETWORK_RETRIES; retry++) {
    if (signal.aborted) throw createAbortError();
    await waitIfPaused();
    await limiter.acquire(waitMs, signal);
    await waitIfPaused();
    if (signal.aborted) throw createAbortError();

    try {
      return await fn();
    } catch (error) {
      if (signal.aborted || isAbortLikeError(error)) {
        throw createAbortError();
      }
      lastError = error;
      if (error instanceof UpstreamRateLimitError) {
        const expDelay = Math.min(MAX_BACKOFF_DELAY_MS, RETRY_DELAY_BASE_MS * Math.pow(2, retry));
        limiter.notifyRateLimit(error.retryAfterMs, expDelay);
      } else if (retry < MAX_NETWORK_RETRIES) {
        const expDelay = Math.min(MAX_BACKOFF_DELAY_MS, RETRY_DELAY_BASE_MS * Math.pow(2, retry));
        await waitMs(expDelay, signal);
      }
      if (retry >= MAX_NETWORK_RETRIES) {
        throw lastError;
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('AI request failed');
}

function persistSuccessToDb(
  profileId: string,
  repo: ServerRepositoryRecord,
  result: { summary: string; tags: string[]; platforms: string[] },
  categories: BatchAnalysisCategoryInput[],
): boolean {
  const analyzedAt = new Date().toISOString();

  return runWithProfileDb(profileId, () => {
    const db = getDb();
    const tx = db.transaction(() => {
      // 在同一同步事务内读取最新 category_locked 与 custom_category，
      // 防止用户在分析途中刚锁定或清空分类时被异步自动归类覆盖。
      const currentRow = db
        .prepare('SELECT category_locked, custom_category, category_edited_at, analyzed_at, analysis_reset_at FROM repositories WHERE id = ?')
        .get(repo.id) as {
          category_locked?: number;
          custom_category?: string | null;
          category_edited_at?: string | null;
          analyzed_at?: string | null;
          analysis_reset_at?: string | null;
        } | undefined;
      if (
        !currentRow
        || (currentRow.analyzed_at ?? null) !== (repo.analyzed_at ?? null)
        || (currentRow.analysis_reset_at ?? null) !== (repo.analysis_reset_at ?? null)
      ) {
        return false;
      }

      const liveCategoryLocked = Boolean(currentRow.category_locked);
      const liveCustomCategory = currentRow.custom_category ?? null;
      const resolvedCategory = resolveServerCategoryAssignment(
        {
          ...repo,
          ai_summary: result.summary,
          category_locked: liveCategoryLocked,
          custom_category: liveCustomCategory,
        },
        result.tags,
        categories,
      );

      const categoryEditedDuringJob = (currentRow.category_edited_at ?? null) !== (repo.category_edited_at ?? null);
      if (!categoryEditedDuringJob && !liveCategoryLocked && liveCustomCategory !== '' && resolvedCategory !== undefined) {
        db.prepare(`
          UPDATE repositories
          SET ai_summary = ?, ai_tags = ?, ai_platforms = ?, analyzed_at = ?, analysis_failed = 0, custom_category = ?
          WHERE id = ?
        `).run(
          result.summary,
          JSON.stringify(result.tags),
          JSON.stringify(result.platforms),
          analyzedAt,
          resolvedCategory,
          repo.id,
        );
      } else {
        db.prepare(`
          UPDATE repositories
          SET ai_summary = ?, ai_tags = ?, ai_platforms = ?, analyzed_at = ?, analysis_failed = 0
          WHERE id = ?
        `).run(
          result.summary,
          JSON.stringify(result.tags),
          JSON.stringify(result.platforms),
          analyzedAt,
          repo.id,
        );
      }
      return true;
    });
    return tx();
  });
}

function persistFailureToDb(profileId: string, repo: ServerRepositoryRecord): boolean {
  const analyzedAt = new Date().toISOString();
  return runWithProfileDb(profileId, () => {
    const db = getDb();
    return db.prepare(`
      UPDATE repositories
      SET analyzed_at = ?, analysis_failed = 1
      WHERE id = ? AND analyzed_at IS ? AND analysis_reset_at IS ?
    `).run(analyzedAt, repo.id, repo.analyzed_at ?? null, repo.analysis_reset_at ?? null).changes > 0;
  });
}

async function runBatchWorkers(
  job: InternalJob,
  repositories: ServerRepositoryRecord[],
  aiConfig: ServerAIConfigRecord,
  githubToken: string | null,
  proxyConfig: ProxyConfig | null,
  categories: BatchAnalysisCategoryInput[],
  limiter: RateLimitCoordinator,
  fetchReadme: NonNullable<BatchAnalysisRuntimeDeps['fetchReadme']>,
  invokeAi: NonNullable<BatchAnalysisRuntimeDeps['invokeAi']>,
  waitMs: NonNullable<BatchAnalysisRuntimeDeps['waitMs']>,
  acquiredProfileRef: boolean,
): Promise<void> {
  let cursor = 0;
  const failure: { error?: Error } = {};
  const workerCount = Math.min(job.snapshot.concurrency, repositories.length);

  const failBatch = (error: unknown) => {
    failure.error ??= error instanceof Error ? error : new Error('Unexpected batch analysis worker failure');
    job.paused = false;
    job.abortController.abort();
    wakePauseWaiters(job);
  };

  const worker = async () => {
    while (true) {
      if (job.abortController.signal.aborted) break;
      if (cursor >= repositories.length) break;
      if (job.paused) {
        try {
          await waitWhilePaused(job);
        } catch {
          break;
        }
      }
      if (job.abortController.signal.aborted) break;

      const idx = cursor++;
      if (idx >= repositories.length) break;
      const repo = repositories[idx];
      job.snapshot.currentRepoFullName = repo.full_name;
      job.snapshot.updatedAt = new Date().toISOString();

      try {
        const result = await analyzeOneRepository(
          repo,
          aiConfig,
          githubToken,
          proxyConfig,
          job.snapshot.language,
          categories,
          limiter,
          fetchReadme,
          invokeAi,
          waitMs,
          () => waitWhilePaused(job),
          job.abortController.signal,
        );
        if (job.abortController.signal.aborted) break;
        try {
          if (persistSuccessToDb(job.profileId, repo, result, categories)) job.snapshot.succeeded += 1;
        } catch (persistErr) {
          failBatch(persistErr);
          break;
        }
        job.snapshot.completed += 1;
        job.snapshot.updatedAt = new Date().toISOString();
      } catch (error) {
        if (job.abortController.signal.aborted || isAbortLikeError(error)) {
          break;
        }
        const message = error instanceof Error ? error.message : String(error);
        logger.errorFromError('ai.batch', `Batch AI analysis failed for ${repo.full_name}`, error, {
          jobId: job.snapshot.jobId,
          repoId: repo.id,
        });
        try {
          if (persistFailureToDb(job.profileId, repo)) {
            job.snapshot.failed += 1;
            job.snapshot.lastError = message;
          }
        } catch (persistErr) {
          failBatch(persistErr);
          break;
        }
        job.snapshot.completed += 1;
        job.snapshot.updatedAt = new Date().toISOString();
      }
    }
  };

  try {
    await Promise.all(Array.from({ length: workerCount }, () => worker().catch(failBatch)));
  } finally {
    if (acquiredProfileRef) {
      releaseProfileDb(job.profileId);
    }
    const now = new Date().toISOString();
    job.paused = false;
    if (job.userStopped) {
      job.snapshot.status = 'stopped';
    } else if (failure.error) {
      job.snapshot.status = 'failed';
      job.snapshot.lastError = failure.error.message;
    } else {
      job.snapshot.status = 'completed';
    }
    job.snapshot.currentRepoFullName = null;
    job.snapshot.finishedAt = job.snapshot.finishedAt || now;
    job.snapshot.updatedAt = now;
  }
}

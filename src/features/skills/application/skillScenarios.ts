import type { UnifiedSkillItem } from '../../../types/aiSkills';

export interface SkillScenario {
  id: string;
  name: string;
  description?: string;
  skillIds: string[];
  enabled: boolean;
  isCustom?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ContextBudgetSummary {
  activeCount: number;
  totalCount: number;
  totalTokens: number;
  activeTokens: number;
  savedTokens: number;
  savedPercent: number;
}

export interface IntentSearchResult {
  item: UnifiedSkillItem;
  score: number;
  matchedTerms: string[];
}

/**
 * Normalize and deduplicate tags across skills (case-insensitive, trimmed).
 */
export function normalizeSkillTags(
  items: UnifiedSkillItem[],
  maxTags = 24,
): Array<{ tag: string; count: number }> {
  const canonicalMap = new Map<string, { tag: string; count: number }>();
  for (const item of items) {
    const seenForSkill = new Set<string>();
    for (const rawTag of item.aiAnalysis?.tags ?? []) {
      const clean = rawTag.trim().replace(/^#+/, '');
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seenForSkill.has(key)) continue;
      seenForSkill.add(key);
      const existing = canonicalMap.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        canonicalMap.set(key, { tag: clean, count: 1 });
      }
    }
  }
  return Array.from(canonicalMap.values())
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
    .slice(0, maxTags);
}

/**
 * Pick up to `maxCount` (default 3) concise core tags for a Skill card.
 */
export function pickCardTags(tags: string[] | undefined, maxCount = 3): string[] {
  if (!Array.isArray(tags) || tags.length === 0) return [];
  const seen = new Set<string>();
  const picked: string[] = [];
  for (const raw of tags) {
    const clean = raw.trim().replace(/^#+/, '');
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(clean);
    if (picked.length >= maxCount) break;
  }
  return picked;
}

/**
 * Estimate context tokens consumed by a Skill when loaded into an Agent prompt.
 */
export function estimateSkillTokens(skill: UnifiedSkillItem): number {
  const contentLen = skill.local?.content?.length ?? 0;
  if (contentLen > 0) {
    // Rough heuristic: ~3.2 chars per token mixed CJK/English Markdown
    return Math.max(120, Math.round(contentLen / 3.2));
  }
  const fileBytes = (skill.remote?.files ?? []).reduce((sum, f) => sum + (f.size ?? 0), 0);
  if (fileBytes > 0) {
    return Math.max(150, Math.round(fileBytes / 3.5));
  }
  return 450;
}

/**
 * Compute active vs total local skills and estimated context token savings.
 */
export function computeContextBudget(skills: UnifiedSkillItem[]): ContextBudgetSummary {
  const localItems = skills.filter((s) => Boolean(s.local));
  const totalCount = localItems.length;
  let activeCount = 0;
  let totalTokens = 0;
  let activeTokens = 0;

  for (const item of localItems) {
    const tokens = estimateSkillTokens(item);
    totalTokens += tokens;
    if (item.local?.enabled !== false) {
      activeCount += 1;
      activeTokens += tokens;
    }
  }

  const savedTokens = Math.max(0, totalTokens - activeTokens);
  const savedPercent = totalTokens > 0 ? Math.round((savedTokens / totalTokens) * 100) : 0;

  return {
    activeCount,
    totalCount,
    totalTokens,
    activeTokens,
    savedTokens,
    savedPercent,
  };
}

export function estimateScenarioTokens(
  scenario: SkillScenario,
  skillMap: Map<string, UnifiedSkillItem>,
): number {
  let total = 0;
  for (const id of scenario.skillIds) {
    const skill = skillMap.get(id);
    if (skill) {
      total += estimateSkillTokens(skill);
    }
  }
  return total;
}

// ── Intent Search Dictionary & Scoring ──────────────────────────────────────

const INTENT_SYNONYM_GROUPS: string[][] = [
  [
    'review',
    'pr',
    'pull',
    'audit',
    'security',
    'vuln',
    'vulnerability',
    '审查',
    '代码审查',
    '安全',
    '漏洞',
    '评审',
  ],
  [
    'frontend',
    'react',
    'vue',
    'css',
    'tailwind',
    'ui',
    'ux',
    'web',
    'perf',
    'performance',
    '前端',
    '界面',
    '样式',
    '性能',
    '优化',
  ],
  [
    'backend',
    'api',
    'server',
    'sql',
    'database',
    'db',
    'node',
    'python',
    'go',
    'rust',
    '后端',
    '接口',
    '数据库',
    '服务端',
  ],
  [
    'test',
    'testing',
    'vitest',
    'jest',
    'playwright',
    'e2e',
    'qa',
    'debug',
    'bug',
    'fix',
    '测试',
    '单测',
    '调试',
    '排错',
    '修复',
  ],
  [
    'ci',
    'cd',
    'deploy',
    'release',
    'docker',
    'k8s',
    'devops',
    'workflow',
    'github',
    'action',
    '发布',
    '部署',
    '运维',
    '流水线',
    '容器',
  ],
  [
    'doc',
    'docs',
    'readme',
    'markdown',
    'write',
    'research',
    'summary',
    'translate',
    '文档',
    '写作',
    '总结',
    '研究',
    '翻译',
    '说明',
  ],
  ['git', 'commit', 'branch', 'merge', 'rebase', 'changelog', '版本', '提交', '分支'],
  [
    'refactor',
    'clean',
    'architecture',
    'design',
    'pattern',
    'lint',
    'format',
    '重构',
    '架构',
    '设计',
    '规范',
    '清理',
  ],
  [
    'mcp',
    'agent',
    'skill',
    'prompt',
    'llm',
    'ai',
    'rag',
    'vector',
    '智能体',
    '提示词',
    '技能',
    '模型',
  ],
];

const SYNONYM_LOOKUP = new Map<string, string[]>();
for (const group of INTENT_SYNONYM_GROUPS) {
  for (const term of group) {
    SYNONYM_LOOKUP.set(term, group);
  }
}

const STOP_WORDS = new Set([
  '帮我',
  '请帮我',
  '我想',
  '需要',
  '一个',
  '可以',
  '用于',
  '或者',
  '以及',
  '关于',
  'the',
  'and',
  'for',
  'with',
  'that',
  'this',
  'help',
  'want',
  'need',
  'please',
  'or',
  'to',
  'of',
  'in',
  'a',
  'an',
]);

function extractIntentTokens(query: string): string[] {
  const lower = query.trim().toLowerCase();
  if (!lower) return [];

  const tokens = new Set<string>();
  // Extract ASCII/alphanumeric words
  const asciiMatches = lower.match(/[a-z0-9._-]+/g) ?? [];
  for (const word of asciiMatches) {
    if (word.length >= 2 && !STOP_WORDS.has(word)) {
      tokens.add(word);
    }
  }

  // Match known CJK terms directly from synonym dictionary
  for (const term of SYNONYM_LOOKUP.keys()) {
    if (/[\u4e00-\u9fff]/.test(term) && lower.includes(term)) {
      tokens.add(term);
    }
  }

  // Also extract CJK bigrams for unmatched Chinese intent phrases
  const cjkSegments = lower.match(/[\u4e00-\u9fff]+/g) ?? [];
  for (const seg of cjkSegments) {
    if (seg.length <= 2 && !STOP_WORDS.has(seg)) {
      tokens.add(seg);
    } else if (seg.length > 2) {
      for (let i = 0; i <= seg.length - 2; i += 1) {
        const gram = seg.slice(i, i + 2);
        if (!STOP_WORDS.has(gram)) {
          tokens.add(gram);
        }
      }
    }
  }

  return Array.from(tokens);
}

function matchesTerm(haystack: string, term: string): boolean {
  if (!term) return false;
  if (/^[a-z0-9]+$/i.test(term) && term.length <= 3) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(haystack);
  }
  return haystack.includes(term);
}

/**
 * Score a single UnifiedSkillItem against a natural language intent query.
 */
export function scoreSkillByIntent(skill: UnifiedSkillItem, query: string): IntentSearchResult {
  const cleanQuery = query.trim().toLowerCase();
  if (!cleanQuery) {
    return { item: skill, score: 1, matchedTerms: [] };
  }

  const name = skill.name.toLowerCase();
  const slug = skill.slug.toLowerCase();
  const description = (skill.description || '').toLowerCase();
  const tags = (skill.aiAnalysis?.tags ?? []).map((t) => t.toLowerCase());
  const sourceRepo = (skill.sourceRepo || '').toLowerCase();
  const rootLabel = (skill.local?.rootLabel || '').toLowerCase();
  const fullHaystack = `${name} ${slug} ${description} ${tags.join(' ')} ${sourceRepo} ${rootLabel}`;

  let score = 0;
  const matchedTerms = new Set<string>();

  // Exact substring bonus
  if (matchesTerm(name, cleanQuery) || matchesTerm(slug, cleanQuery)) {
    score += 120;
    matchedTerms.add(cleanQuery);
  } else if (matchesTerm(fullHaystack, cleanQuery)) {
    score += 75;
    matchedTerms.add(cleanQuery);
  }

  const tokens = extractIntentTokens(cleanQuery);
  for (const token of tokens) {
    let tokenMatched = false;
    if (matchesTerm(name, token) || matchesTerm(slug, token)) {
      score += 36;
      matchedTerms.add(token);
      tokenMatched = true;
    } else if (tags.some((t) => matchesTerm(t, token) || matchesTerm(token, t))) {
      score += 28;
      matchedTerms.add(token);
      tokenMatched = true;
    } else if (matchesTerm(description, token) || matchesTerm(sourceRepo, token)) {
      score += 18;
      matchedTerms.add(token);
      tokenMatched = true;
    }

    // Synonym expansion for natural language intent recall
    const synonyms = SYNONYM_LOOKUP.get(token);
    if (synonyms) {
      for (const syn of synonyms) {
        if (syn === token) continue;
        if (matchesTerm(name, syn) || matchesTerm(slug, syn)) {
          score += tokenMatched ? 8 : 24;
          matchedTerms.add(syn);
          break;
        }
        if (tags.some((t) => matchesTerm(t, syn))) {
          score += tokenMatched ? 6 : 20;
          matchedTerms.add(syn);
          break;
        }
        if (matchesTerm(description, syn) || matchesTerm(sourceRepo, syn)) {
          score += tokenMatched ? 4 : 14;
          matchedTerms.add(syn);
          break;
        }
      }
    }
  }

  return {
    item: skill,
    score,
    matchedTerms: Array.from(matchedTerms),
  };
}

/**
 * Millisecond local intent recall + weighted ranking.
 */
export function searchSkillsByIntent(items: UnifiedSkillItem[], query: string): UnifiedSkillItem[] {
  const clean = query.trim();
  if (!clean) return items;
  return items
    .map((item) => scoreSkillByIntent(item, clean))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name))
    .map((entry) => entry.item);
}

// ── Heuristic & AI Scenario Clustering ──────────────────────────────────────

interface HeuristicBucket {
  id: string;
  name: string;
  localizedNames: Record<string, string>;
  keywords: string[];
}

const HEURISTIC_BUCKETS: HeuristicBucket[] = [
  {
    id: 'scenario-frontend',
    name: 'Frontend & UI',
    localizedNames: {
      zh: '前端与界面',
      'zh-tw': '前端與介面',
    },
    keywords: [
      'react',
      'vue',
      'css',
      'tailwind',
      'frontend',
      'ui',
      'ux',
      'web',
      'vite',
      '前端',
      '界面',
      '样式',
      '性能',
    ],
  },
  {
    id: 'scenario-review-security',
    name: 'PR & Security Review',
    localizedNames: {
      zh: '代码审查与安全',
      'zh-tw': '程式碼審查與安全',
    },
    keywords: [
      'review',
      'pr',
      'security',
      'audit',
      'vuln',
      'lint',
      '审查',
      '安全',
      '漏洞',
      '代码审查',
    ],
  },
  {
    id: 'scenario-ci-release',
    name: 'CI & Release Ops',
    localizedNames: {
      zh: 'CI 与发布运维',
      'zh-tw': 'CI 與發佈維運',
    },
    keywords: [
      'ci',
      'cd',
      'deploy',
      'release',
      'docker',
      'k8s',
      'devops',
      'workflow',
      'git',
      '发布',
      '部署',
      '运维',
    ],
  },
  {
    id: 'scenario-docs-research',
    name: 'Docs & Research',
    localizedNames: {
      zh: '文档与研究',
      'zh-tw': '文件與研究',
    },
    keywords: [
      'doc',
      'docs',
      'readme',
      'markdown',
      'write',
      'research',
      'summary',
      '文档',
      '研究',
      '总结',
      '写作',
    ],
  },
  {
    id: 'scenario-testing-debug',
    name: 'Testing & Debug',
    localizedNames: {
      zh: '测试与调试',
      'zh-tw': '測試與除錯',
    },
    keywords: [
      'test',
      'vitest',
      'jest',
      'playwright',
      'e2e',
      'debug',
      'bug',
      '测试',
      '调试',
      '排错',
    ],
  },
];

const GENERAL_SCENARIO_NAMES: Record<string, string> = {
  zh: '通用工具',
  'zh-tw': '通用工具',
};

function pickLocalizedScenarioName(
  defaultName: string,
  localizedNames: Record<string, string>,
  language?: string,
): string {
  if (!language) return defaultName;
  const key = language.trim().toLowerCase();
  return localizedNames[key] || localizedNames[key.split('-')[0]] || defaultName;
}

export function buildDefaultHeuristicScenarios(
  skills: UnifiedSkillItem[],
  nowIso = new Date().toISOString(),
  language?: string,
): SkillScenario[] {
  const assigned = new Map<string, string[]>();
  const unassigned: string[] = [];

  for (const skill of skills) {
    const text = [skill.name, skill.slug, skill.description, ...(skill.aiAnalysis?.tags ?? [])]
      .join(' ')
      .toLowerCase();

    let bestBucket: HeuristicBucket | null = null;
    let bestHits = 0;
    for (const bucket of HEURISTIC_BUCKETS) {
      let hits = 0;
      for (const kw of bucket.keywords) {
        if (matchesTerm(text, kw)) hits += 1;
      }
      if (hits > bestHits) {
        bestHits = hits;
        bestBucket = bucket;
      }
    }

    if (bestBucket) {
      const list = assigned.get(bestBucket.id) ?? [];
      list.push(skill.id);
      assigned.set(bestBucket.id, list);
    } else {
      unassigned.push(skill.id);
    }
  }

  const skillById = new Map(skills.map((s) => [s.id, s]));
  const scenarios: SkillScenario[] = [];

  for (const bucket of HEURISTIC_BUCKETS) {
    const ids = assigned.get(bucket.id);
    if (!ids || ids.length === 0) continue;
    const anyEnabled = ids.some((id) => skillById.get(id)?.local?.enabled !== false);
    scenarios.push({
      id: bucket.id,
      name: pickLocalizedScenarioName(bucket.name, bucket.localizedNames, language),
      skillIds: ids,
      enabled: anyEnabled,
      isCustom: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  }

  if (unassigned.length > 0) {
    const anyEnabled = unassigned.some((id) => skillById.get(id)?.local?.enabled !== false);
    scenarios.push({
      id: 'scenario-general',
      name: pickLocalizedScenarioName('General Tools', GENERAL_SCENARIO_NAMES, language),
      skillIds: unassigned,
      enabled: anyEnabled,
      isCustom: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  }

  return scenarios;
}

export function buildScenarioClassificationPrompt(
  skills: UnifiedSkillItem[],
  targetLanguageLabel: string,
): { system: string; user: string } {
  const catalog = skills.slice(0, 80).map((s) => ({
    id: s.id,
    name: s.name,
    description: (s.description || '').slice(0, 140),
    tags: (s.aiAnalysis?.tags ?? []).slice(0, 4),
  }));

  return {
    system: [
      'You organize AI Agent Skills into 3 to 6 practical work scenario profiles (e.g. Frontend Dev, PR Security Review, CI & Release Ops, Docs & Research).',
      `Respond strictly in ${targetLanguageLabel}.`,
      'Return ONLY a valid JSON object with a single key "scenarios" containing an array of objects:',
      '{ "scenarios": [{ "name": "Scenario Name", "description": "Short purpose", "skillIds": ["id1", "id2"] }] }',
      'Every provided skillId should appear in at least one scenario.',
    ].join('\n'),
    user: JSON.stringify(catalog),
  };
}

export function parseScenarioClassificationResponse(
  rawText: string,
  skills: UnifiedSkillItem[],
  nowIso = new Date().toISOString(),
  language?: string,
): SkillScenario[] {
  const validIds = new Set(skills.map((s) => s.id));
  const skillById = new Map(skills.map((s) => [s.id, s]));
  const jsonMatch = String(rawText || '').match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    return buildDefaultHeuristicScenarios(skills, nowIso, language);
  }
  try {
    const parsed = JSON.parse(jsonMatch[0]) as {
      scenarios?: Array<{ name?: unknown; description?: unknown; skillIds?: unknown }>;
    };
    if (!Array.isArray(parsed.scenarios)) {
      return buildDefaultHeuristicScenarios(skills, nowIso, language);
    }
    const scenarios: SkillScenario[] = [];
    parsed.scenarios.forEach((entry, index) => {
      const name = typeof entry?.name === 'string' ? entry.name.trim() : '';
      if (!name) return;
      const skillIds = Array.isArray(entry.skillIds)
        ? Array.from(
            new Set(
              entry.skillIds.filter(
                (id): id is string => typeof id === 'string' && validIds.has(id),
              ),
            ),
          )
        : [];
      if (skillIds.length === 0) return;
      const anyEnabled = skillIds.some((id) => skillById.get(id)?.local?.enabled !== false);
      scenarios.push({
        id: `scenario-ai-${index + 1}-${name
          .toLowerCase()
          .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
          .slice(0, 24)}`,
        name,
        description: typeof entry.description === 'string' ? entry.description.trim() : undefined,
        skillIds,
        enabled: anyEnabled,
        isCustom: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    });
    return scenarios.length > 0
      ? scenarios
      : buildDefaultHeuristicScenarios(skills, nowIso, language);
  } catch {
    return buildDefaultHeuristicScenarios(skills, nowIso, language);
  }
}

export function buildIntentRerankPrompt(
  skills: UnifiedSkillItem[],
  query: string,
): { system: string; user: string } {
  const candidates = skills.slice(0, 40).map((s) => ({
    id: s.id,
    name: s.name,
    description: (s.description || '').slice(0, 160),
    tags: (s.aiAnalysis?.tags ?? []).slice(0, 5),
  }));
  return {
    system: [
      'You semantically rank AI Agent Skills by how well they match a user task intent.',
      'Return ONLY a valid JSON object: { "rankedIds": ["most_relevant_id", "..."] }.',
      'Include only IDs that are relevant to the user intent, ordered from most relevant to least relevant.',
    ].join('\n'),
    user: JSON.stringify({ intent: query, candidates }),
  };
}

export function parseIntentRerankResponse(rawText: string, validIds: Set<string>): string[] {
  const jsonMatch = String(rawText || '').match(/\{[\s\S]*\}/);
  if (!jsonMatch) return [];
  try {
    const parsed = JSON.parse(jsonMatch[0]) as { rankedIds?: unknown };
    if (!Array.isArray(parsed.rankedIds)) return [];
    return Array.from(
      new Set(
        parsed.rankedIds.filter((id): id is string => typeof id === 'string' && validIds.has(id)),
      ),
    );
  } catch {
    return [];
  }
}

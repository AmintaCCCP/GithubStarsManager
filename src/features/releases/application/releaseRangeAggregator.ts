import type { Release } from '../../../types';

export interface ReleaseBreakingChangeItem {
  releaseId: number;
  tagName: string;
  text: string;
}

export interface ReleaseSecuritySignalItem {
  releaseId: number;
  tagName: string;
  identifiers: string[];
  text: string;
}

export interface ReleaseRiskSignals {
  hasSecurityFix: boolean;
  hasBreakingChange: boolean;
  cveIds: string[];
  ghsaIds: string[];
  securityIdentifiers: string[];
  securityItems: ReleaseSecuritySignalItem[];
  breakingChanges: ReleaseBreakingChangeItem[];
}

export interface AggregatedReleaseRange {
  fromRelease: Release;
  toRelease: Release;
  /** 区间内按时间倒序排列的版本列表（最新目标版本在前，方便展示）。 */
  releasesDesc: Release[];
  /** 区间内按时间正序排列的版本列表（较早版本在前，方便 AI 按演进顺序理解）。 */
  releasesAsc: Release[];
  versionCount: number;
  breakingChanges: ReleaseBreakingChangeItem[];
  combinedChangelogMarkdown: string;
}

const BREAKING_HEADING_RE =
  /^#{1,6}\s+.*(?:(?<![a-z-])breaking\s+changes?(?![a-z])|破坏性变更|不兼容变更|重大变更|(?<![a-z-])major\s+changes?(?![a-z]))/i;
const SECURITY_HEADING_RE =
  /^#{1,6}\s+.*(?:(?<![a-z-])security(?:\s+(?:fixes?|updates?|advisories?|patches?))?(?![a-z])|(?<![a-z-])vulnerabilit(?:y|ies)(?![a-z])|安全修复|安全更新|安全补丁|漏洞修复)/i;
const ANY_HEADING_RE = /^#{1,6}\s+/;
const BREAKING_LINE_RE =
  /(?:(?<![a-z-])BREAKING[\s_-]*CHANGE\b|(?<![a-z-])breaking\s*:|⚠️|破坏性变更|不兼容变更|\[breaking\]|\*\*breaking\*\*|^(?:[-*+]\s+)?[a-z]+(?:\([^)]+\))?!:)/i;
const BREAKING_LINE_NON_EMOJI_RE =
  /(?:(?<![a-z-])BREAKING[\s_-]*CHANGE\b|(?<![a-z-])breaking\s*:|破坏性变更|不兼容变更|\[breaking\]|\*\*breaking\*\*|^(?:[-*+]\s+)?[a-z]+(?:\([^)]+\))?!:)/i;
const ZH_NEGATED_BREAKING_RE =
  /(?:无|暂无|没有|非|不含|不包含|未(?:包含|发现|引入|造成|产生|包括)|不存在|不涉及|不包括|不会(?:带来|引入|造成|产生|导致|有)?|不(?:带来|引入|造成|产生|导致))\s*(?:发现|带来|引入|造成|产生|导致|包含|存在|涉及)?\s*(?:任何|已知)?\s*(?:重大|显著)?\s*(?:破坏性变更|不兼容变更|重大变更)/g;
const EN_NEGATED_BREAKING_RE =
  /(?<![a-z-])(?:no|without|zero|none|never|not(?:\s+a)?)\s+(?:(?:introduc(?:e|es|ed|ing)|includ(?:e|es|ed|ing)|contain(?:s|ed|ing)?|has|have|had|having|bring(?:s|ing)?|brought|add(?:s|ed|ing)?|creat(?:e|es|ed|ing)|caus(?:e|es|ed|ing))\s+)?(?:any\s+)?(?:(?:known|major|significant)\s+)*(?:breaking|major)[\s_-]+changes?(?![a-z])/gi;
const EN_NEGATED_BREAKING_LIST_RE =
  /(?<![a-z-])(?:no|without|zero)\s+(?:any\s+)?(?:[a-z0-9-]+\s*,?\s+){0,5}(?:and|or)\s+(?:(?:known|major|significant)\s+)*(?:breaking|major)[\s_-]+changes?(?![a-z])/gi;
const EN_NEGATED_BREAKING_OF_RE =
  /(?<![a-z-])(?:none|not\s+any)\s+of\s+(?:the|these|those|its)\s+(?:(?:are|is)\s+)?(?:(?:known|major|significant)\s+)*(?:breaking|major)[\s_-]+changes?(?![a-z])/gi;
const EN_NEGATED_BREAKING_PASSIVE_RE =
  /(?<![a-z-])(?:breaking|major)[\s_-]+changes?\s+(?:(?:are|is|were|was|has|have|had)\s+(?:not\s+(?:been\s+)?|never\s+(?:been\s+)?)(?:included|introduced|present|expected)|(?:are|is|were|was)\s+not\s+part\s+of)(?![a-z])/gi;
const EMPTY_BREAKING_DECLARATION_RE =
  /^(?:无|暂无|没有|暂无变更|无变更|no|none(?:\s+of\s+(?:the\s+)?(?:above|these|those))?|n\/a|na|nil|null|nothing|0|否|-+|—+|–+)$/i;
const SUFFIX_NEGATED_BREAKING_LINE_RE =
  /^(?:(?:本版本|此版本|本次更新|本次发布|this\s+release|upgrade|update)\s*[:：\-—–]?\s*(?:has\s+)?)?(?:breaking[\s_-]*changes?|破坏性变更|不兼容变更|重大变更)\s*(?:[:：\-—–]\s*|\(\s*|（\s*)(?:无|暂无|没有|暂无变更|无变更|no|none(?:\s+of\s+(?:the\s+)?(?:above|these|those))?|n\/a|na|nil|null|nothing|0|否)\s*(?:\)|）)?$/i;
const CONTRAST_BREAKING_RE =
  /(?:但是|不过|除了|除外|但|(?<![a-z])(?:but|however|except)(?![a-z]))/i;
const CVE_RE = /\bCVE-\d{4}-\d{4,}\b/gi;
const GHSA_RE = /\bGHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}\b/gi;
const SECURITY_LINE_RE =
  /(?:\bCVE-\d{4}-\d{4,}\b|\bGHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}\b|(?<![a-z-])security\s+(?:fix|patch|advisory|vulnerability)(?![a-z])|(?<![a-z-])vulnerability\s+fix(?![a-z])|\[security\]|\*\*security\*\*|安全修复|安全漏洞|漏洞修复)/i;

function stripMarkdownDecorations(text: string): string {
  return text
    .replace(/[*_`~]/g, '')
    .replace(/[。.!！;；:：]+$/g, '')
    .trim();
}

function stripNegatedBreakingPhrases(text: string): string {
  return text
    .replace(ZH_NEGATED_BREAKING_RE, ' ')
    .replace(EN_NEGATED_BREAKING_RE, ' ')
    .replace(EN_NEGATED_BREAKING_LIST_RE, ' ')
    .replace(EN_NEGATED_BREAKING_OF_RE, ' ')
    .replace(EN_NEGATED_BREAKING_PASSIVE_RE, ' ');
}

const HEADING_EMPTY_SUFFIX_RE =
  /(?:[:：\-—–]\s*|\(\s*|（\s*)(?:无|暂无|没有|no|none(?:\s+of\s+(?:the\s+)?(?:above|these|those))?|n\/a|na|nil|null|nothing|0|否)\s*(?:\)|）)?\s*$/i;

function isNegatedBreakingHeading(trimmedHeading: string): boolean {
  const headingText = trimmedHeading
    .replace(ANY_HEADING_RE, '')
    .replace(/\s+#+\s*$/, '')
    .trim();
  const normalizedHeading = stripMarkdownDecorations(headingText);
  if (HEADING_EMPTY_SUFFIX_RE.test(normalizedHeading)) return true;
  const stripped = stripNegatedBreakingPhrases(normalizedHeading);
  if (stripped === normalizedHeading) return false;
  return !BREAKING_HEADING_RE.test(`# ${stripped}`);
}

function isEmptyOrNegatedBreakingSectionLine(rawLine: string): boolean {
  const cleaned = cleanBulletText(rawLine);
  if (!cleaned) return true;
  const plain = stripMarkdownDecorations(cleaned);
  if (
    !plain ||
    EMPTY_BREAKING_DECLARATION_RE.test(plain) ||
    (SUFFIX_NEGATED_BREAKING_LINE_RE.test(plain) && !CONTRAST_BREAKING_RE.test(plain))
  ) {
    return true;
  }

  const stripped = stripNegatedBreakingPhrases(cleaned);
  if (stripped === cleaned) return false;

  // 若同一行包含转折词（如“但/except”）或显式正向破坏性标记，则保留该条目避免误伤真实变更
  if (BREAKING_LINE_NON_EMOJI_RE.test(stripped) || CONTRAST_BREAKING_RE.test(stripped)) {
    return false;
  }
  return true;
}

function matchesPositiveBreakingLine(trimmedLine: string): boolean {
  if (!BREAKING_LINE_RE.test(trimmedLine)) return false;
  const plain = stripMarkdownDecorations(cleanBulletText(trimmedLine));
  if (plain && SUFFIX_NEGATED_BREAKING_LINE_RE.test(plain) && !CONTRAST_BREAKING_RE.test(plain)) {
    return false;
  }
  const stripped = stripNegatedBreakingPhrases(trimmedLine);
  if (stripped === trimmedLine) return true;
  // 存在否定短语时，仅当剥离否定短语后仍存在明确的非纯 emoji 破坏性标记才视为真实破坏性变更
  return BREAKING_LINE_NON_EMOJI_RE.test(stripped);
}

const RISK_SIGNAL_CACHE_MAX = 2000;
const riskSignalCache = new Map<string, ReleaseRiskSignals>();

function buildRiskSignalCacheKey(release: Release): string {
  const body = release.body ?? '';
  const bodyLen = body.length;
  const sample = bodyLen > 64 ? `${body.slice(0, 32)}:${body.slice(-32)}` : body;
  return `${release.id}:${release.published_at}:${bodyLen}:${sample}`;
}

function getPublishedTimestamp(release: Release): number {
  const ts = Date.parse(release.published_at);
  return Number.isNaN(ts) ? 0 : ts;
}

function cleanBulletText(line: string): string {
  return line
    .trim()
    .replace(/^[-*+]\s+/, '')
    .replace(/^\d+\.\s+/, '')
    .trim();
}

function extractLineSecurityIdentifiers(text: string): { cves: string[]; ghsas: string[] } {
  const cves: string[] = [];
  const ghsas: string[] = [];
  const cveMatches = text.match(CVE_RE);
  if (cveMatches) {
    for (const match of cveMatches) {
      const normalized = match.toUpperCase();
      if (!cves.includes(normalized)) cves.push(normalized);
    }
  }
  const ghsaMatches = text.match(GHSA_RE);
  if (ghsaMatches) {
    for (const match of ghsaMatches) {
      const normalized = `GHSA-${match.slice(5).toLowerCase()}`;
      if (!ghsas.includes(normalized)) ghsas.push(normalized);
    }
  }
  return { cves, ghsas };
}

/**
 * 从单个 Release 正文与标题提取安全修复（CVE / GHSA / 安全修复章节与条目）及破坏性变更信号。
 * 纯同步本地解析，跳过 Markdown 代码块并对解析结果做内存缓存。
 */
export function extractReleaseRiskSignals(release: Release): ReleaseRiskSignals {
  const cacheKey = buildRiskSignalCacheKey(release);
  const cached = riskSignalCache.get(cacheKey);
  if (cached) return cached;

  const body = release.body?.trim() ?? '';
  const title = release.name?.trim() ?? '';

  const cveSet = new Set<string>();
  const ghsaSet = new Set<string>();
  const securityItems: ReleaseSecuritySignalItem[] = [];
  const seenSecurity = new Set<string>();
  const breakingChanges: ReleaseBreakingChangeItem[] = [];
  const seenBreaking = new Set<string>();

  const pushBreaking = (rawText: string) => {
    const cleaned = cleanBulletText(rawText);
    if (!cleaned || cleaned.length < 3) return;
    const dedupeKey = cleaned.toLowerCase();
    if (seenBreaking.has(dedupeKey)) return;
    seenBreaking.add(dedupeKey);
    breakingChanges.push({
      releaseId: release.id,
      tagName: release.tag_name,
      text: cleaned,
    });
  };

  const pushSecurity = (rawText: string) => {
    const cleaned = cleanBulletText(rawText);
    if (!cleaned || cleaned.length < 3) return;
    const { cves, ghsas } = extractLineSecurityIdentifiers(cleaned);
    for (const id of cves) cveSet.add(id);
    for (const id of ghsas) ghsaSet.add(id);
    const dedupeKey = cleaned.toLowerCase();
    if (seenSecurity.has(dedupeKey)) return;
    seenSecurity.add(dedupeKey);
    securityItems.push({
      releaseId: release.id,
      tagName: release.tag_name,
      identifiers: [...cves, ...ghsas],
      text: cleaned,
    });
  };

  if (title) {
    const titleIds = extractLineSecurityIdentifiers(title);
    if (titleIds.cves.length > 0 || titleIds.ghsas.length > 0 || SECURITY_LINE_RE.test(title)) {
      pushSecurity(title);
    }
  }

  if (body) {
    const lines = body.split(/\r?\n/);
    let inBreakingSection = false;
    let inSecuritySection = false;
    let codeFence: { char: string; length: number } | null = null;

    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      const fenceMatch = trimmed.match(/^(`{3,}|~{3,})(.*)$/);
      if (fenceMatch) {
        const fenceToken = fenceMatch[1];
        const trailing = fenceMatch[2];
        if (!codeFence) {
          codeFence = { char: fenceToken[0], length: fenceToken.length };
        } else if (
          fenceToken[0] === codeFence.char &&
          fenceToken.length >= codeFence.length &&
          trailing.trim() === ''
        ) {
          codeFence = null;
        }
        continue;
      }
      if (codeFence) continue;

      if (ANY_HEADING_RE.test(trimmed)) {
        inBreakingSection = BREAKING_HEADING_RE.test(trimmed) && !isNegatedBreakingHeading(trimmed);
        inSecuritySection = SECURITY_HEADING_RE.test(trimmed);
        const headingIds = extractLineSecurityIdentifiers(trimmed);
        if (headingIds.cves.length > 0 || headingIds.ghsas.length > 0) {
          pushSecurity(trimmed.replace(/^#{1,6}\s+/, ''));
        }
        continue;
      }

      if (!trimmed) continue;

      const isSubstantiveLine =
        /^[-*+]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed) || trimmed.length > 8;

      if (inBreakingSection && isSubstantiveLine) {
        if (!isEmptyOrNegatedBreakingSectionLine(trimmed)) {
          pushBreaking(trimmed);
        }
      } else if (!inBreakingSection && matchesPositiveBreakingLine(trimmed)) {
        pushBreaking(trimmed);
      }

      if (inSecuritySection && isSubstantiveLine) {
        pushSecurity(trimmed);
      } else if (!inSecuritySection && SECURITY_LINE_RE.test(trimmed)) {
        pushSecurity(trimmed);
      }
    }
  }

  const cveIds = Array.from(cveSet);
  const ghsaIds = Array.from(ghsaSet);
  const securityIdentifiers = [...cveIds, ...ghsaIds];
  const result: ReleaseRiskSignals = {
    hasSecurityFix: securityIdentifiers.length > 0 || securityItems.length > 0,
    hasBreakingChange: breakingChanges.length > 0,
    cveIds,
    ghsaIds,
    securityIdentifiers,
    securityItems,
    breakingChanges,
  };

  if (riskSignalCache.size >= RISK_SIGNAL_CACHE_MAX) {
    const oldestKey = riskSignalCache.keys().next().value;
    if (oldestKey !== undefined) {
      riskSignalCache.delete(oldestKey);
    }
  }
  riskSignalCache.set(cacheKey, result);
  return result;
}

/**
 * 从单个 Release 的正文提取破坏性变更（Breaking Changes）条目。
 */
export function extractBreakingChangesFromRelease(release: Release): ReleaseBreakingChangeItem[] {
  return extractReleaseRiskSignals(release).breakingChanges;
}

/**
 * 聚合两个版本标签 `fromTag → toTag` 之间的所有 Release 变更与破坏性变更。
 * 若 `fromTag` 晚于 `toTag`，自动规范化为较早版本 → 较新版本。
 * 升级区间语义：包含 `(fromTag, toTag]` 之间的全部版本（若 `fromTag === toTag` 则包含该单个版本）。
 */
export function aggregateReleaseRange(
  releases: readonly Release[],
  fromTag: string,
  toTag: string,
): AggregatedReleaseRange | null {
  if (releases.length === 0) return null;

  // 按发布时间升序排列（较旧在前，较新在后）；同时间戳保持原始相对顺序的逆序（GitHub API 默认新在前）
  const indexed = releases.map((release, index) => ({ release, index }));
  const sortedAsc = [...indexed]
    .sort((a, b) => {
      const diff = getPublishedTimestamp(a.release) - getPublishedTimestamp(b.release);
      return diff !== 0 ? diff : b.index - a.index;
    })
    .map((entry) => entry.release);

  const rawFromIndex = sortedAsc.findIndex((r) => r.tag_name === fromTag);
  const rawToIndex = sortedAsc.findIndex((r) => r.tag_name === toTag);
  if (rawFromIndex === -1 || rawToIndex === -1) return null;

  const startIdx = Math.min(rawFromIndex, rawToIndex);
  const endIdx = Math.max(rawFromIndex, rawToIndex);

  const fromRelease = sortedAsc[startIdx];
  const toRelease = sortedAsc[endIdx];

  // 若选择不同版本，区间为 (startIdx, endIdx]（即从 v1.8.0 升级到 v2.1.0 涉及的新增版本：v1.9.0, v2.0.0, v2.0.2, v2.1.0）
  const releasesAsc =
    startIdx === endIdx ? [sortedAsc[endIdx]] : sortedAsc.slice(startIdx + 1, endIdx + 1);
  const releasesDesc = [...releasesAsc].reverse();

  const breakingChanges: ReleaseBreakingChangeItem[] = [];
  const seenBreaking = new Set<string>();
  for (const rel of releasesDesc) {
    for (const item of extractBreakingChangesFromRelease(rel)) {
      const key = `${item.tagName}:${item.text.toLowerCase()}`;
      if (!seenBreaking.has(key)) {
        seenBreaking.add(key);
        breakingChanges.push(item);
      }
    }
  }

  const combinedChangelogMarkdown = releasesDesc
    .map((rel) => {
      const heading =
        rel.name && rel.name !== rel.tag_name
          ? `## ${rel.tag_name} — ${rel.name}`
          : `## ${rel.tag_name}`;
      const body = rel.body?.trim() || '_No release notes provided._';
      return `${heading}\n${body}`;
    })
    .join('\n\n---\n\n');

  return {
    fromRelease,
    toRelease,
    releasesDesc,
    releasesAsc,
    versionCount: releasesAsc.length,
    breakingChanges,
    combinedChangelogMarkdown,
  };
}

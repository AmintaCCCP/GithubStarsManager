import type { Release } from '../../../types';

export interface ReleaseBreakingChangeItem {
  releaseId: number;
  tagName: string;
  text: string;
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
const ANY_HEADING_RE = /^#{1,6}\s+/;
const BREAKING_LINE_RE =
  /(?:(?<![a-z-])BREAKING[\s_-]*CHANGE\b|(?<![a-z-])breaking\s*:|⚠️|破坏性变更|不兼容变更|\[breaking\]|\*\*breaking\*\*|^(?:[-*+]\s+)?[a-z]+(?:\([^)]+\))?!:)/i;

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

/**
 * 从单个 Release 的正文提取破坏性变更（Breaking Changes）条目。
 */
export function extractBreakingChangesFromRelease(release: Release): ReleaseBreakingChangeItem[] {
  const body = release.body?.trim();
  if (!body) return [];

  const items: ReleaseBreakingChangeItem[] = [];
  const seen = new Set<string>();
  const lines = body.split(/\r?\n/);

  let inBreakingSection = false;
  let codeFence: { char: string; length: number } | null = null;

  const pushItem = (rawText: string) => {
    const cleaned = cleanBulletText(rawText);
    if (!cleaned || cleaned.length < 3) return;
    const dedupeKey = cleaned.toLowerCase();
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    items.push({
      releaseId: release.id,
      tagName: release.tag_name,
      text: cleaned,
    });
  };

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
      inBreakingSection = BREAKING_HEADING_RE.test(trimmed);
      continue;
    }

    if (!trimmed) continue;

    if (inBreakingSection) {
      if (/^[-*+]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed) || trimmed.length > 8) {
        pushItem(trimmed);
      }
      continue;
    }

    if (BREAKING_LINE_RE.test(trimmed)) {
      pushItem(trimmed);
    }
  }

  return items;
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

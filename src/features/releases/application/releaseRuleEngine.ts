import type { Release } from '../../../types';
import { DEFAULT_REPO_RELEASE_RULE, type RepoReleaseRule } from '../../../types/releaseMonitor';

export const MAX_VERSION_REGEX_LENGTH = 200;

// Structural check for nested quantifiers and quantified alternations that can cause catastrophic backtracking.
function hasReDoSRisk(pattern: string): boolean {
  const stack: Array<{ hasQuantifier: boolean; hasAlternation: boolean }> = [
    { hasQuantifier: false, hasAlternation: false },
  ];
  let inCharClass = false;
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (inCharClass) {
      if (ch === ']') inCharClass = false;
      continue;
    }
    if (ch === '[') {
      inCharClass = true;
      continue;
    }
    if (ch === '(') {
      stack.push({ hasQuantifier: false, hasAlternation: false });
      continue;
    }
    if (ch === '|') {
      stack[stack.length - 1].hasAlternation = true;
      continue;
    }
    if (ch === ')') {
      if (stack.length > 1) {
        const closed = stack.pop()!;
        let isQuantified = false;
        let isRepeated = false;
        const next = pattern[i + 1];
        if (next === '+' || next === '*') {
          isQuantified = true;
          isRepeated = true;
        } else if (next === '{') {
          const m = /^\{\d+,(\d*)\}/.exec(pattern.slice(i + 1));
          if (m) {
            isQuantified = true;
            isRepeated = m[1] === '' || Number(m[1]) > 1;
          }
        } else if (next === '?') {
          isQuantified = true;
        }
        if (isRepeated && (closed.hasQuantifier || closed.hasAlternation)) return true;
        if (isQuantified || closed.hasQuantifier) stack[stack.length - 1].hasQuantifier = true;
      }
      continue;
    }
    if (ch === '+' || ch === '*') {
      stack[stack.length - 1].hasQuantifier = true;
      continue;
    }
    if (ch === '{') {
      const m = /^\{\d+,(\d*)\}/.exec(pattern.slice(i));
      if (m) {
        if (m[1] === '' || Number(m[1]) > 1) stack[stack.length - 1].hasQuantifier = true;
        i += m[0].length - 1;
      }
    }
  }
  return false;
}

export type RegexValidationErrorCode = 'too_long' | 'unsafe_pattern' | 'invalid_syntax';

export interface RegexValidationResult {
  valid: boolean;
  errorCode?: RegexValidationErrorCode;
  errorMessage?: string;
  regex?: RegExp;
}

export interface RepoRuleValidationResult {
  valid: boolean;
  includeError?: RegexValidationResult;
  excludeError?: RegexValidationResult;
}

export interface RulePreviewItem {
  id: number;
  tag_name: string;
  name: string;
  prerelease: boolean;
  matched: boolean;
  reason: 'matched' | 'prerelease_excluded' | 'include_mismatch' | 'exclude_matched';
}

export function validateVersionRegex(pattern: string): RegexValidationResult {
  const trimmed = pattern.trim();
  if (!trimmed) {
    return { valid: true };
  }
  if (trimmed.length > MAX_VERSION_REGEX_LENGTH) {
    return {
      valid: false,
      errorCode: 'too_long',
      errorMessage: `Pattern exceeds maximum length of ${MAX_VERSION_REGEX_LENGTH} characters`,
    };
  }
  if (hasReDoSRisk(trimmed)) {
    return {
      valid: false,
      errorCode: 'unsafe_pattern',
      errorMessage: 'Pattern contains nested quantifiers or repeated alternations',
    };
  }
  try {
    const regex = new RegExp(trimmed);
    return { valid: true, regex };
  } catch (error) {
    return {
      valid: false,
      errorCode: 'invalid_syntax',
      errorMessage: error instanceof Error ? error.message : 'Invalid regular expression',
    };
  }
}

export function validateRepoReleaseRule(rule: RepoReleaseRule): RepoRuleValidationResult {
  const includeError = validateVersionRegex(rule.version_include_regex);
  const excludeError = validateVersionRegex(rule.version_exclude_regex);
  return {
    valid: includeError.valid && excludeError.valid,
    includeError: includeError.valid ? undefined : includeError,
    excludeError: excludeError.valid ? undefined : excludeError,
  };
}

export function resolveEffectiveIncludePrerelease(
  globalIncludePreRelease: boolean,
  rule?: RepoReleaseRule,
): boolean {
  const mode = rule?.prerelease_mode ?? DEFAULT_REPO_RELEASE_RULE.prerelease_mode;
  if (mode === 'include') return true;
  if (mode === 'exclude') return false;
  return globalIncludePreRelease;
}

export function evaluateReleaseAgainstRule(
  release: Pick<Release, 'tag_name' | 'name' | 'prerelease'>,
  globalIncludePreRelease: boolean,
  rule?: RepoReleaseRule,
): { matched: boolean; reason: RulePreviewItem['reason'] } {
  const allowPrerelease = resolveEffectiveIncludePrerelease(globalIncludePreRelease, rule);
  if (release.prerelease && !allowPrerelease) {
    return { matched: false, reason: 'prerelease_excluded' };
  }

  const targetText = release.tag_name || release.name || '';
  const includePattern = rule?.version_include_regex?.trim() ?? '';
  if (includePattern) {
    const includeCheck = validateVersionRegex(includePattern);
    if (includeCheck.valid && includeCheck.regex && !includeCheck.regex.test(targetText)) {
      return { matched: false, reason: 'include_mismatch' };
    }
  }

  const excludePattern = rule?.version_exclude_regex?.trim() ?? '';
  if (excludePattern) {
    const excludeCheck = validateVersionRegex(excludePattern);
    if (excludeCheck.valid && excludeCheck.regex && excludeCheck.regex.test(targetText)) {
      return { matched: false, reason: 'exclude_matched' };
    }
  }

  return { matched: true, reason: 'matched' };
}

export function shouldIncludeRelease(
  release: Pick<Release, 'tag_name' | 'name' | 'prerelease'>,
  globalIncludePreRelease: boolean,
  rule?: RepoReleaseRule,
): boolean {
  return evaluateReleaseAgainstRule(release, globalIncludePreRelease, rule).matched;
}

export function previewRuleMatches(
  releases: Array<Pick<Release, 'id' | 'tag_name' | 'name' | 'prerelease'>>,
  globalIncludePreRelease: boolean,
  rule: RepoReleaseRule,
): RulePreviewItem[] {
  return releases.map((release) => {
    const evaluation = evaluateReleaseAgainstRule(release, globalIncludePreRelease, rule);
    return {
      id: release.id,
      tag_name: release.tag_name,
      name: release.name ?? release.tag_name,
      prerelease: Boolean(release.prerelease),
      matched: evaluation.matched,
      reason: evaluation.reason,
    };
  });
}

export function hasCustomRepoRule(rule?: RepoReleaseRule): boolean {
  if (!rule) return false;
  return (
    rule.prerelease_mode !== 'inherit' ||
    Boolean(rule.version_include_regex?.trim()) ||
    Boolean(rule.version_exclude_regex?.trim()) ||
    Boolean(rule.installed_version?.trim()) ||
    Boolean(rule.local_target) ||
    Boolean(
      rule.post_download_hook &&
      (rule.post_download_hook.enabled || rule.post_download_hook.command?.trim()),
    )
  );
}

export interface ParsedComparableVersion {
  raw: string;
  core: number[];
  prerelease: Array<number | string>;
}

const NON_PRERELEASE_SUFFIX_TOKENS = new Set([
  'stable',
  'release',
  'final',
  'ga',
  'x86',
  'x64',
  'x86_64',
  'i386',
  'i686',
  'ia32',
  'amd64',
  'arm64',
  'aarch64',
  'universal',
  'mac',
  'macos',
  'osx',
  'darwin',
  'win',
  'win32',
  'win64',
  'windows',
  'linux',
]);

function isNonPrereleaseSuffixToken(token: string): boolean {
  if (NON_PRERELEASE_SUFFIX_TOKENS.has(token)) return true;
  if (token.includes('_')) {
    const subTokens = token.split('_').filter(Boolean);
    return subTokens.length > 0 && subTokens.every((sub) => NON_PRERELEASE_SUFFIX_TOKENS.has(sub));
  }
  return false;
}

function normalizeComparablePrerelease(rawPrerelease: string | undefined): Array<number | string> {
  if (!rawPrerelease) return [];
  const rawParts = rawPrerelease.split('.').filter(Boolean);
  if (rawParts.length === 0) return [];
  const normalizedTokens = rawParts.flatMap((part) =>
    part.toLowerCase().split('-').filter(Boolean),
  );
  if (
    normalizedTokens.length > 0 &&
    normalizedTokens.every((token) => isNonPrereleaseSuffixToken(token))
  ) {
    return [];
  }
  return rawParts.map((part) =>
    /^\d+$/.test(part) ? Number.parseInt(part, 10) : part.toLowerCase(),
  );
}

/**
 * Extract a comparable semver-like version tuple from tags or local version strings
 * such as "v14.1.1", "V2.0.0", "release-2.4.0-beta.1", "1.2.3+build.5", "1.2.3-x86_64",
 * "ripgrep 14.0.3", or CalVer dates like "20240203-110809-5046fc22".
 */
export function parseComparableVersion(
  input: string | null | undefined,
): ParsedComparableVersion | null {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  const match = trimmed.match(
    /(?:^|[^0-9A-Za-z])[vV]?(\d+(?:\.\d+){1,3})(?:-([0-9A-Za-z._-]+))?(?:\+[0-9A-Za-z._-]+)?/,
  );
  if (match) {
    const core = match[1].split('.').map((segment) => Number.parseInt(segment, 10));
    if (core.some((part) => !Number.isFinite(part))) return null;
    const prerelease = normalizeComparablePrerelease(match[2]);
    return { raw: trimmed, core, prerelease };
  }

  // Fallback for 8-digit CalVer date versions such as WezTerm "20240203" / "20240203-110809-5046fc22"
  // Parsed as [year, month, day] so "20240203" compares equal to "2024.02.03".
  const calverMatch = trimmed.match(
    /(?:^|[^0-9A-Za-z])[vV]?(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?:$|[^0-9])/,
  );
  if (!calverMatch) return null;
  const year = Number.parseInt(calverMatch[1], 10);
  const month = Number.parseInt(calverMatch[2], 10);
  const day = Number.parseInt(calverMatch[3], 10);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null;
  return { raw: trimmed, core: [year, month, day], prerelease: [] };
}

/**
 * Compare two release/installed version strings.
 * Returns > 0 if `a > b`, < 0 if `a < b`, 0 if equal, or null if either cannot be parsed.
 */
export function compareReleaseVersions(
  a: string | null | undefined,
  b: string | null | undefined,
): number | null {
  const parsedA = parseComparableVersion(a);
  const parsedB = parseComparableVersion(b);
  if (!parsedA || !parsedB) return null;

  const maxLen = Math.max(parsedA.core.length, parsedB.core.length);
  for (let i = 0; i < maxLen; i += 1) {
    const left = parsedA.core[i] ?? 0;
    const right = parsedB.core[i] ?? 0;
    if (left !== right) return left > right ? 1 : -1;
  }

  const aPre = parsedA.prerelease;
  const bPre = parsedB.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const maxPre = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < maxPre; i += 1) {
    const left = aPre[i];
    const right = bPre[i];
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    if (left === right) continue;
    if (typeof left === 'number' && typeof right === 'number') {
      return left > right ? 1 : -1;
    }
    if (typeof left === 'number') return -1;
    if (typeof right === 'number') return 1;
    return left < right ? -1 : 1;
  }
  return 0;
}

export type ReleaseVersionRelation = 'upgrade' | 'same' | 'downgrade' | 'unknown';

/**
 * Classify the version direction between a release tag and an installed local version.
 * Returns:
 * - `'upgrade'` when `releaseTag` is strictly newer than `installedVersion`
 * - `'same'` when both versions are equal
 * - `'downgrade'` when `releaseTag` is strictly older than `installedVersion`
 * - `'unknown'` when either version is missing or cannot be parsed
 */
export function classifyReleaseVersionRelation(
  releaseTag: string | null | undefined,
  installedVersion: string | null | undefined,
): ReleaseVersionRelation {
  const release = typeof releaseTag === 'string' ? releaseTag.trim() : '';
  const installed = typeof installedVersion === 'string' ? installedVersion.trim() : '';
  if (!release || !installed) return 'unknown';

  const compared = compareReleaseVersions(release, installed);
  if (compared === null) return 'unknown';
  if (compared > 0) return 'upgrade';
  if (compared < 0) return 'downgrade';
  return 'same';
}

/**
 * Returns true when `latestTag` is strictly newer than `installedVersion`.
 * Returns false when either version cannot be compared.
 */
export function isReleaseNewerThanInstalled(
  latestTag: string | null | undefined,
  installedVersion: string | null | undefined,
): boolean {
  return classifyReleaseVersionRelation(latestTag, installedVersion) === 'upgrade';
}

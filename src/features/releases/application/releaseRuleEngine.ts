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
    Boolean(rule.version_include_regex.trim()) ||
    Boolean(rule.version_exclude_regex.trim())
  );
}

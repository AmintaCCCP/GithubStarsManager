import { describe, expect, it } from 'vitest';
import {
  MAX_VERSION_REGEX_LENGTH,
  classifyReleaseVersionRelation,
  compareReleaseVersions,
  evaluateReleaseAgainstRule,
  hasCustomRepoRule,
  isReleaseNewerThanInstalled,
  previewRuleMatches,
  shouldIncludeRelease,
  validateRepoReleaseRule,
  validateVersionRegex,
} from './releaseRuleEngine';
import { DEFAULT_REPO_RELEASE_RULE, type RepoReleaseRule } from '../../../types/releaseMonitor';

describe('releaseRuleEngine', () => {
  it('validates regex syntax and enforces maximum length', () => {
    expect(validateVersionRegex('').valid).toBe(true);
    expect(validateVersionRegex('^v\\d+\\.\\d+\\.\\d+$').valid).toBe(true);

    const invalid = validateVersionRegex('[unclosed');
    expect(invalid.valid).toBe(false);
    expect(invalid.errorCode).toBe('invalid_syntax');

    const tooLong = validateVersionRegex('a'.repeat(MAX_VERSION_REGEX_LENGTH + 1));
    expect(tooLong.valid).toBe(false);
    expect(tooLong.errorCode).toBe('too_long');
  });

  it('evaluates prerelease inherit/include/exclude modes properly', () => {
    const preRelease = { tag_name: 'v2.0.0-beta.1', name: 'Beta 1', prerelease: true };
    const stableRelease = { tag_name: 'v2.0.0', name: 'Release 2.0', prerelease: false };

    expect(shouldIncludeRelease(preRelease, false, DEFAULT_REPO_RELEASE_RULE)).toBe(false);
    expect(shouldIncludeRelease(preRelease, true, DEFAULT_REPO_RELEASE_RULE)).toBe(true);

    const includePre: RepoReleaseRule = {
      ...DEFAULT_REPO_RELEASE_RULE,
      prerelease_mode: 'include',
    };
    expect(shouldIncludeRelease(preRelease, false, includePre)).toBe(true);

    const excludePre: RepoReleaseRule = {
      ...DEFAULT_REPO_RELEASE_RULE,
      prerelease_mode: 'exclude',
    };
    expect(shouldIncludeRelease(preRelease, true, excludePre)).toBe(false);
    expect(shouldIncludeRelease(stableRelease, true, excludePre)).toBe(true);
  });

  it('applies include and exclude regex rules and returns match reasons', () => {
    const rule: RepoReleaseRule = {
      prerelease_mode: 'include',
      version_include_regex: '^v\\d+\\.\\d+\\.\\d+',
      version_exclude_regex: 'nightly|canary',
    };

    expect(
      evaluateReleaseAgainstRule(
        { tag_name: 'v1.2.3', name: 'v1.2.3', prerelease: false },
        false,
        rule,
      ),
    ).toEqual({ matched: true, reason: 'matched' });

    expect(
      evaluateReleaseAgainstRule(
        { tag_name: 'release-2026', name: 'r', prerelease: false },
        false,
        rule,
      ),
    ).toEqual({ matched: false, reason: 'include_mismatch' });

    expect(
      evaluateReleaseAgainstRule(
        { tag_name: 'v1.2.3-nightly', name: 'Nightly', prerelease: true },
        false,
        rule,
      ),
    ).toEqual({ matched: false, reason: 'exclude_matched' });
  });

  it('produces live preview items and detects custom rules', () => {
    const rule: RepoReleaseRule = {
      prerelease_mode: 'exclude',
      version_include_regex: '^v',
      version_exclude_regex: '',
    };
    expect(hasCustomRepoRule(DEFAULT_REPO_RELEASE_RULE)).toBe(false);
    expect(hasCustomRepoRule(rule)).toBe(true);
    expect(validateRepoReleaseRule(rule).valid).toBe(true);

    const previews = previewRuleMatches(
      [
        { id: 1, tag_name: 'v1.0.0', name: 'v1', prerelease: false },
        { id: 2, tag_name: 'v1.1.0-rc.1', name: 'rc1', prerelease: true },
      ],
      true,
      rule,
    );
    expect(previews).toHaveLength(2);
    expect(previews[0].matched).toBe(true);
    expect(previews[1].matched).toBe(false);
    expect(previews[1].reason).toBe('prerelease_excluded');
  });

  it('compares semver tags accurately and detects updatable releases', () => {
    expect(compareReleaseVersions('v2.0.0', 'v1.9.9')).toBe(1);
    expect(compareReleaseVersions('1.2.3', 'v1.2.3')).toBe(0);
    expect(compareReleaseVersions('v1.0.0-beta.1', 'v1.0.0')).toBe(-1);
    expect(compareReleaseVersions('v1.0.0-rc.2', 'v1.0.0-rc.1')).toBe(1);
    expect(compareReleaseVersions('v1.0.0-alpha-1', 'v1.0.0-alpha.1')).toBe(1);
    expect(compareReleaseVersions('v1.0.0-alpha.2', 'v1.0.0-alpha-1')).toBe(-1);
    expect(compareReleaseVersions('v1.0.0-beta', 'v1.0.0-alpha')).toBe(1);

    expect(isReleaseNewerThanInstalled('v2.1.0', 'v2.0.0')).toBe(true);
    expect(isReleaseNewerThanInstalled('v2.0.0', 'v2.0.0')).toBe(false);
    expect(isReleaseNewerThanInstalled('v2.0.0', undefined)).toBe(false);
    expect(isReleaseNewerThanInstalled('nightly', 'latest')).toBe(false);
    expect(isReleaseNewerThanInstalled('latest', 'nightly')).toBe(false);

    expect(
      hasCustomRepoRule({
        ...DEFAULT_REPO_RELEASE_RULE,
        installed_version: 'v1.0.0',
      }),
    ).toBe(true);
    expect(
      hasCustomRepoRule({
        ...DEFAULT_REPO_RELEASE_RULE,
        post_download_hook: {
          enabled: false,
          type: 'custom',
          command: 'echo updated',
        },
      }),
    ).toBe(true);
    expect(
      hasCustomRepoRule({
        ...DEFAULT_REPO_RELEASE_RULE,
        post_download_hook: {
          enabled: false,
          type: 'custom',
          command: '',
        },
      }),
    ).toBe(false);
  });

  it('handles uppercase V prefixes, non-prerelease platform/channel suffixes, and CalVer dates', () => {
    expect(compareReleaseVersions('V2.0.0', 'v2.0.0')).toBe(0);
    expect(compareReleaseVersions('V2.1.0', '2.0.0')).toBe(1);
    expect(isReleaseNewerThanInstalled('v2.0.0', 'V2.0.0')).toBe(false);

    // Installed versions carrying arch/platform/channel suffixes are NOT prereleases
    expect(compareReleaseVersions('v1.2.3', '1.2.3-arm64')).toBe(0);
    expect(compareReleaseVersions('v1.2.3', '1.2.3-x64')).toBe(0);
    expect(compareReleaseVersions('v1.2.3', '1.2.3-x86_64')).toBe(0);
    expect(compareReleaseVersions('v1.2.3', '1.2.3-linux-x86_64')).toBe(0);
    expect(compareReleaseVersions('v1.2.3', '1.2.3-x86')).toBe(0);
    expect(compareReleaseVersions('v1.2.3', '1.2.3-i386')).toBe(0);
    expect(compareReleaseVersions('v1.2.3', '1.2.3-i686')).toBe(0);
    expect(compareReleaseVersions('v1.2.3', '1.2.3-ia32')).toBe(0);
    expect(compareReleaseVersions('v1.2.3', '1.2.3-universal')).toBe(0);
    expect(compareReleaseVersions('v1.2.3', '1.2.3-stable')).toBe(0);
    expect(compareReleaseVersions('v1.2.3', '1.2.3-macos-arm64')).toBe(0);
    expect(compareReleaseVersions('v1.2.3', '1.2.3-macos_arm64')).toBe(0);
    expect(isReleaseNewerThanInstalled('v1.2.3', '1.2.3-arm64')).toBe(false);
    expect(isReleaseNewerThanInstalled('v1.2.3', '1.2.3-x86_64')).toBe(false);
    expect(isReleaseNewerThanInstalled('v1.2.4', '1.2.3-arm64')).toBe(true);

    // Genuine prereleases (including mixed prerelease + arch suffixes) still compare older than stable
    expect(isReleaseNewerThanInstalled('v1.2.3', '1.2.3-beta.1')).toBe(true);
    expect(isReleaseNewerThanInstalled('v1.2.3', '1.2.3-rc.1')).toBe(true);
    expect(isReleaseNewerThanInstalled('v1.2.3', '1.2.3-beta-arm64')).toBe(true);
    expect(isReleaseNewerThanInstalled('v1.2.3', '1.2.3-rc.1-x64')).toBe(true);

    // 8-digit CalVer dates (e.g. WezTerm) compare equivalently with dotted YYYY.MM.DD
    expect(compareReleaseVersions('20240203-110809-5046fc22', '20240203')).toBe(0);
    expect(compareReleaseVersions('20240203', '2024.02.03')).toBe(0);
    expect(compareReleaseVersions('2024.02.03', '20240203-110809-5046fc22')).toBe(0);
    expect(compareReleaseVersions('2024.09.01', '20240203')).toBe(1);
    expect(isReleaseNewerThanInstalled('20240203-110809-5046fc22', '20240203')).toBe(false);
    expect(isReleaseNewerThanInstalled('2024.02.03', '20240203')).toBe(false);
    expect(isReleaseNewerThanInstalled('20240901-120000-abcdef12', '20240203')).toBe(true);
  });

  it('classifies upgrade, same, downgrade, prerelease, and unknown version relations', () => {
    expect(classifyReleaseVersionRelation('v2.1.0', 'v2.0.0')).toBe('upgrade');
    expect(classifyReleaseVersionRelation('v2.0.0', 'v2.0.0')).toBe('same');
    expect(classifyReleaseVersionRelation('v1.9.0', 'v2.0.0')).toBe('downgrade');
    expect(classifyReleaseVersionRelation('v0.172.0', 'v0.174.0-pre')).toBe('downgrade');
    expect(classifyReleaseVersionRelation('v1.2.3-beta.1', 'v1.2.3')).toBe('downgrade');
    expect(classifyReleaseVersionRelation('v1.2.3-alpha.1', 'v1.2.3-beta.1')).toBe('downgrade');
    expect(classifyReleaseVersionRelation('v1.2.3', 'v1.2.3-beta.1')).toBe('upgrade');
    expect(classifyReleaseVersionRelation('v1.2.3', '1.2.3-arm64')).toBe('same');
    expect(classifyReleaseVersionRelation('20240203', '20240901')).toBe('downgrade');
    expect(classifyReleaseVersionRelation('nightly', 'v2.0.0')).toBe('unknown');
    expect(classifyReleaseVersionRelation('v2.0.0', 'latest')).toBe('unknown');
    expect(classifyReleaseVersionRelation('v2.0.0', '')).toBe('unknown');
    expect(classifyReleaseVersionRelation(undefined, 'v2.0.0')).toBe('unknown');
  });
});

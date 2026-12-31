import { describe, expect, it } from 'vitest';
import type { Release } from '../../../types';
import {
  aggregateReleaseRange,
  extractBreakingChangesFromRelease,
  extractReleaseRiskSignals,
} from './releaseRangeAggregator';

function makeRelease(id: number, tag: string, publishedAt: string, body: string): Release {
  return {
    id,
    tag_name: tag,
    name: `Release ${tag}`,
    body,
    published_at: publishedAt,
    html_url: `https://github.com/owner/repo/releases/tag/${tag}`,
    assets: [],
    repository: { id: 1, full_name: 'owner/repo', name: 'repo' },
  };
}

describe('releaseRangeAggregator', () => {
  const r10 = makeRelease(1, 'v1.0.0', '2026-01-01T00:00:00Z', 'Initial release.');
  const r11 = makeRelease(
    2,
    'v1.1.0',
    '2026-02-01T00:00:00Z',
    [
      '## Features',
      '- Added dark mode',
      '',
      '## Breaking Changes',
      '- Removed legacy v1 config file format',
      '- Dropped Node 16 support',
      '',
      '```ts',
      '// BREAKING CHANGE inside code block should be ignored',
      '```',
    ].join('\n'),
  );
  const r12 = makeRelease(
    3,
    'v1.2.0',
    '2026-03-01T00:00:00Z',
    ['## Fixes', '- Fixed startup crash', '- feat!: renamed CLI flag --out to --output'].join('\n'),
  );

  it('extracts breaking changes from headings and inline markers while ignoring fenced code blocks', () => {
    const items = extractBreakingChangesFromRelease(r11);
    expect(items).toEqual([
      { releaseId: 2, tagName: 'v1.1.0', text: 'Removed legacy v1 config file format' },
      { releaseId: 2, tagName: 'v1.1.0', text: 'Dropped Node 16 support' },
    ]);

    const items12 = extractBreakingChangesFromRelease(r12);
    expect(items12).toEqual([
      { releaseId: 3, tagName: 'v1.2.0', text: 'feat!: renamed CLI flag --out to --output' },
    ]);
  });

  it('ignores non-breaking wording and markers inside tilde or backtick code fences', () => {
    const release = makeRelease(
      4,
      'v1.3.0',
      '2026-04-01T00:00:00Z',
      [
        '## Fixes',
        '- non-breaking change',
        '',
        '## Non-breaking changes',
        '- harmless documentation update',
        '',
        '~~~md',
        '## Breaking Changes',
        '- BREAKING CHANGE: tilde fence content must be ignored',
        '```js',
        '- BREAKING CHANGE: nested backtick marker must stay inside the tilde fence',
        '~~~',
        '',
        '```md',
        '```js',
        '- BREAKING CHANGE: backtick fence content must be ignored',
        '```',
        '',
        '## Breaking Changes',
        '- Actually removed the legacy API',
      ].join('\n'),
    );

    expect(extractBreakingChangesFromRelease(release)).toEqual([
      { releaseId: 4, tagName: 'v1.3.0', text: 'Actually removed the legacy API' },
    ]);
  });

  it('aggregates releases between fromTag and toTag exclusively of fromTag and inclusively of toTag', () => {
    const summary = aggregateReleaseRange([r12, r11, r10], 'v1.0.0', 'v1.2.0');
    expect(summary).not.toBeNull();
    expect(summary?.fromRelease.tag_name).toBe('v1.0.0');
    expect(summary?.toRelease.tag_name).toBe('v1.2.0');
    expect(summary?.versionCount).toBe(2);
    expect(summary?.releasesDesc.map((r) => r.tag_name)).toEqual(['v1.2.0', 'v1.1.0']);
    expect(summary?.breakingChanges).toHaveLength(3);
    expect(summary?.combinedChangelogMarkdown).toContain('## v1.1.0');
    expect(summary?.combinedChangelogMarkdown).toContain('## v1.2.0');
    expect(summary?.combinedChangelogMarkdown).not.toContain('Initial release.');
  });

  it('automatically normalizes reversed fromTag/toTag selections', () => {
    const summary = aggregateReleaseRange([r12, r11, r10], 'v1.2.0', 'v1.0.0');
    expect(summary?.fromRelease.tag_name).toBe('v1.0.0');
    expect(summary?.toRelease.tag_name).toBe('v1.2.0');
    expect(summary?.versionCount).toBe(2);
  });

  it('handles identical fromTag and toTag by returning that single release', () => {
    const summary = aggregateReleaseRange([r12, r11, r10], 'v1.2.0', 'v1.2.0');
    expect(summary?.versionCount).toBe(1);
    expect(summary?.releasesDesc.map((r) => r.tag_name)).toEqual(['v1.2.0']);
  });
});

describe('extractReleaseRiskSignals', () => {
  it('detects CVE, GHSA, security fix lines, and breaking changes while ignoring fenced code blocks', () => {
    const release = makeRelease(
      901,
      'v3.0.0',
      '2026-06-01T00:00:00Z',
      [
        '## Security',
        '- Fixed auth bypass (CVE-2026-12345 and GHSA-abcd-1234-ef56)',
        '```ts',
        '// CVE-2026-99999 inside code fence must be ignored',
        'BREAKING CHANGE: code fence example must be ignored',
        '```',
        'BREAKING CHANGE: Dropped legacy v1 token format',
      ].join('\n'),
    );

    const signals = extractReleaseRiskSignals(release);
    expect(signals.hasSecurityFix).toBe(true);
    expect(signals.hasBreakingChange).toBe(true);
    expect(signals.securityIdentifiers).toEqual(['CVE-2026-12345', 'GHSA-abcd-1234-ef56']);
    expect(signals.breakingChanges).toHaveLength(1);
    expect(signals.breakingChanges[0].text).toContain('Dropped legacy v1 token format');
    // Cached reference identity on repeated call
    expect(extractReleaseRiskSignals(release)).toBe(signals);
  });

  it('does not trigger false positives when security or breaking keywords appear only inside code blocks', () => {
    const release = makeRelease(
      902,
      'v3.0.1',
      '2026-06-02T00:00:00Z',
      [
        'Routine documentation update.',
        '```bash',
        'echo "CVE-2026-54321"',
        'echo "BREAKING CHANGE: none"',
        '```',
      ].join('\n'),
    );

    const signals = extractReleaseRiskSignals(release);
    expect(signals.hasSecurityFix).toBe(false);
    expect(signals.hasBreakingChange).toBe(false);
    expect(signals.securityIdentifiers).toEqual([]);
    expect(signals.breakingChanges).toEqual([]);
  });

  it('ignores Chinese and English negated breaking-change statements and empty breaking sections', () => {
    const zhNegated = makeRelease(
      903,
      'v3.1.0',
      '2026-06-03T00:00:00Z',
      [
        '本次发布重点优化了构建性能，无破坏性变更，推荐所有项目平滑升级。',
        '- 暂无破坏性变更',
        '- 没有不兼容变更',
        '- 非破坏性变更，仅优化内部实现',
        '- 不含任何重大变更，也不涉及破坏性变更',
        '- ⚠️ 暂无破坏性变更',
        '',
        '## 无破坏性变更',
        '- 支持新的缓存策略',
        '',
        '### 破坏性变更：无',
        '- 常规性能优化',
        '',
        '### 破坏性变更',
        '- 暂无。',
      ].join('\n'),
    );

    const zhSignals = extractReleaseRiskSignals(zhNegated);
    expect(zhSignals.hasBreakingChange).toBe(false);
    expect(zhSignals.breakingChanges).toEqual([]);

    const enNegated = makeRelease(
      904,
      'v3.1.1',
      '2026-06-04T00:00:00Z',
      [
        'This release includes no breaking changes and zero breaking changes for plugins.',
        'Upgrade safely without breaking changes (no known breaking changes).',
        '',
        '### No Breaking Changes',
        '- Improved startup time',
        '',
        '### Breaking Changes: None',
        '- Internal refactor',
        '',
        '## Breaking Changes',
        '- None.',
        '- N/A',
        '- *None*',
        '- No breaking changes in this release.',
      ].join('\n'),
    );

    const enSignals = extractReleaseRiskSignals(enNegated);
    expect(enSignals.hasBreakingChange).toBe(false);
    expect(enSignals.breakingChanges).toEqual([]);
  });

  it('preserves real breaking changes when mixed with negated phrases or empty items', () => {
    const mixed = makeRelease(
      905,
      'v4.0.0',
      '2026-06-05T00:00:00Z',
      [
        '## Breaking Changes',
        '- No breaking changes for v3 users',
        '- Removed legacy `prisma.$use` middleware API',
        '- No breaking changes for CLI, but Node.js 18 support was dropped',
        '',
        '## Highlights',
        '- 默认配置无破坏性变更，但 BREAKING CHANGE: 移除了旧版 v1 REST 接口',
        '- ⚠️ 移除了已废弃的 `--legacy` 参数',
      ].join('\n'),
    );

    const signals = extractReleaseRiskSignals(mixed);
    expect(signals.hasBreakingChange).toBe(true);
    expect(signals.breakingChanges.map((item) => item.text)).toEqual([
      'Removed legacy `prisma.$use` middleware API',
      'No breaking changes for CLI, but Node.js 18 support was dropped',
      '默认配置无破坏性变更，但 BREAKING CHANGE: 移除了旧版 v1 REST 接口',
      '⚠️ 移除了已废弃的 `--legacy` 参数',
    ]);
  });

  it('ignores suffix-negated non-heading lines and "without any breaking change" phrases', () => {
    const suffixNegated = makeRelease(
      906,
      'v4.1.0',
      '2026-06-06T00:00:00Z',
      [
        '## Highlights',
        '- 破坏性变更：无',
        '- 不兼容变更: 暂无',
        '- Breaking change: None',
        '**Breaking Change**: N/A',
        '- **Breaking Changes**: None.',
        'Upgrade safely without any breaking change across plugins.',
        'Without any known breaking changes for existing configs.',
      ].join('\n'),
    );

    const signals = extractReleaseRiskSignals(suffixNegated);
    expect(signals.hasBreakingChange).toBe(false);
    expect(signals.breakingChanges).toEqual([]);

    const realAndContrast = makeRelease(
      907,
      'v4.2.0',
      '2026-06-07T00:00:00Z',
      [
        '## Highlights',
        '- 破坏性变更：无',
        '- 破坏性变更：移除了旧版同步协议',
        '- Breaking change: dropped Node.js 18 support',
        '- 破坏性变更：无，但 BREAKING CHANGE: 移除了 v1 兼容层',
      ].join('\n'),
    );

    const realSignals = extractReleaseRiskSignals(realAndContrast);
    expect(realSignals.hasBreakingChange).toBe(true);
    expect(realSignals.breakingChanges.map((item) => item.text)).toEqual([
      '破坏性变更：移除了旧版同步协议',
      'Breaking change: dropped Node.js 18 support',
      '破坏性变更：无，但 BREAKING CHANGE: 移除了 v1 兼容层',
    ]);
  });

  it('handles negated headings and declarations with punctuation, no/zero, and list phrasing', () => {
    const release = makeRelease(
      908,
      'v4.3.0',
      '2026-06-08T00:00:00Z',
      [
        '### Breaking Changes: None.',
        '- Internal refactor',
        '### **Breaking Changes**: No',
        '- Routine cleanup',
        '### Breaking Changes: 0',
        '- Documentation update',
        '### 破坏性变更：无。',
        '- 性能优化',
        '### Breaking Changes: None of the above',
        '- Documentation update',
        '## Breaking Changes',
        '- Breaking changes: No',
        '- Breaking changes: 0',
        '- None of the above',
        '- Removed legacy API',
        '## Highlights',
        '- Breaking change: No',
        '- Breaking change: 0',
        '- No bug fixes or breaking changes.',
        '- None of these are breaking changes.',
        '- Without introducing breaking changes.',
        '- 不会带来任何破坏性变更',
        '- 没有发现破坏性变更',
        '- 不包括破坏性变更',
        '- Breaking change: No, but removed legacy API',
      ].join('\n'),
    );

    const signals = extractReleaseRiskSignals(release);
    expect(signals.breakingChanges.map((item) => item.text)).toEqual([
      'Removed legacy API',
      'Breaking change: No, but removed legacy API',
    ]);
  });

  it('handles closing ATX hashes and verb/passive negated breaking-change declarations', () => {
    const release = makeRelease(
      909,
      'v4.4.0',
      '2026-06-09T00:00:00Z',
      [
        '### Breaking Changes: None ###',
        '- Internal refactor',
        '### **Breaking Changes**: None ###',
        '- Documentation update',
        '## Highlights',
        '- This release does not include any breaking change.',
        '- Breaking change is not included in this release.',
        '- 本次更新未引入任何破坏性变更。',
        '- 未产生破坏性变更',
        '## Notes',
        '- Breaking change: removed old API',
      ].join('\n'),
    );

    const signals = extractReleaseRiskSignals(release);
    expect(signals.breakingChanges.map((item) => item.text)).toEqual([
      'Breaking change: removed old API',
    ]);
  });
});

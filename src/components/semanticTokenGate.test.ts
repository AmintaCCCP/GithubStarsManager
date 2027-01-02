import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SCAN_ROOTS = [path.resolve(__dirname, '.'), path.resolve(__dirname, '../features')];
const THEME_CSS_FILES = [
  path.resolve(__dirname, '../styles/theme.css'),
  path.resolve(__dirname, '../index.css'),
];

const ALLOWLIST_MARKER = 'semantic-token-allow-white';
const SEMANTIC_SOLID_SURFACE_RE =
  /\b(?:bg-accent-solid|bg-primary|bg-destructive|bg-destructive-solid)\b/;
const HARDCODED_WHITE_CLASS_RE = /\b(?:text-white|bg-white\/)/;
const BG_WHITE_ALPHA_RE = /\bbg-white\//;
const COMMENT_ONLY_LINE_RE = /^\s*(?:\/\/|\/\*|\*)/;
const SEMANTIC_COLOR_CLASS_RE =
  /(?:^|[\s"'`:])(?<full>(?<utility>text|bg|border|ring|accent|fill|stroke|outline|divide|from|to|via)-(?<token>(?:brand|danger|warning|accent|destructive|success)(?:-[a-z0-9-]+)?)(?:\/[0-9]+)?)(?=$|[\s"'`},;)])/g;

export interface ThemeColorTokenRegistry {
  colorTokens: Set<string>;
  textColorTokens: Set<string>;
  borderColorTokens: Set<string>;
}

export interface SemanticTokenViolation {
  file: string;
  line: number;
  className?: string;
  snippet: string;
  reason: string;
}

export function extractThemeInlineBlocks(cssContent: string): string[] {
  const blocks: string[] = [];
  const headerRe = /@theme\s+inline\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = headerRe.exec(cssContent)) !== null) {
    let depth = 1;
    let cursor = match.index + match[0].length;
    const start = cursor;
    while (cursor < cssContent.length && depth > 0) {
      const ch = cssContent[cursor];
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
      cursor += 1;
    }
    if (depth === 0) {
      blocks.push(cssContent.slice(start, cursor - 1));
    }
  }
  return blocks;
}

export function parseThemeColorTokens(cssContents: string[]): ThemeColorTokenRegistry {
  const colorTokens = new Set<string>();
  const textColorTokens = new Set<string>();
  const borderColorTokens = new Set<string>();

  for (const content of cssContents) {
    for (const block of extractThemeInlineBlocks(content)) {
      for (const m of block.matchAll(/--color-([a-z0-9-]+)\s*:/g)) {
        if (m[1]) colorTokens.add(m[1]);
      }
      for (const m of block.matchAll(/--text-color-([a-z0-9-]+)\s*:/g)) {
        if (m[1]) textColorTokens.add(m[1]);
      }
      for (const m of block.matchAll(/--border-color-([a-z0-9-]+)\s*:/g)) {
        if (m[1]) borderColorTokens.add(m[1]);
      }
    }
  }

  return { colorTokens, textColorTokens, borderColorTokens };
}

function loadRepositoryThemeColorTokens(): ThemeColorTokenRegistry {
  const cssContents = THEME_CSS_FILES.map((filePath) => fs.readFileSync(filePath, 'utf8'));
  return parseThemeColorTokens(cssContents);
}

function isDefinedSemanticColorToken(
  utility: string,
  token: string,
  registry: ThemeColorTokenRegistry,
): boolean {
  if (registry.colorTokens.has(token)) return true;
  if (utility === 'text' && registry.textColorTokens.has(token)) return true;
  if (utility === 'border' && registry.borderColorTokens.has(token)) return true;
  return false;
}

export function scanSourceForUndefinedSemanticTokens(
  content: string,
  fileLabel: string,
  registry: ThemeColorTokenRegistry,
): SemanticTokenViolation[] {
  const violations: SemanticTokenViolation[] = [];
  const lines = content.split('\n');

  lines.forEach((line, idx) => {
    if (COMMENT_ONLY_LINE_RE.test(line)) return;

    SEMANTIC_COLOR_CLASS_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = SEMANTIC_COLOR_CLASS_RE.exec(line)) !== null) {
      const full = match.groups?.full;
      const utility = match.groups?.utility;
      const token = match.groups?.token;
      if (!full || !utility || !token) continue;

      if (!isDefinedSemanticColorToken(utility, token, registry)) {
        violations.push({
          file: fileLabel,
          line: idx + 1,
          className: full,
          snippet: line.trim(),
          reason: `Undefined Tailwind @theme inline semantic color class "${full}" (missing --color-${token}${utility === 'text' ? ` / --text-color-${token}` : utility === 'border' ? ` / --border-color-${token}` : ''} in src/styles/theme.css or src/index.css).`,
        });
      }
    }
  });

  return violations;
}

function collectSourceFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSourceFiles(fullPath));
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

function hasAllowlistComment(lines: string[], lineIndex: number): boolean {
  const current = lines[lineIndex] ?? '';
  const prev = lineIndex > 0 ? (lines[lineIndex - 1] ?? '') : '';
  return current.includes(ALLOWLIST_MARKER) || prev.includes(ALLOWLIST_MARKER);
}

export function scanSourceForSemanticTokenViolations(
  content: string,
  fileLabel: string,
): SemanticTokenViolation[] {
  const violations: SemanticTokenViolation[] = [];
  const lines = content.split('\n');

  lines.forEach((line, idx) => {
    if (hasAllowlistComment(lines, idx)) return;

    if (SEMANTIC_SOLID_SURFACE_RE.test(line) && HARDCODED_WHITE_CLASS_RE.test(line)) {
      violations.push({
        file: fileLabel,
        line: idx + 1,
        snippet: line.trim(),
        reason:
          'Semantic solid surface (bg-accent-solid/bg-primary/bg-destructive*) must pair with semantic foreground tokens (text-on-accent/text-primary-foreground/text-on-destructive), not hardcoded text-white or bg-white/.',
      });
      return;
    }

    if (BG_WHITE_ALPHA_RE.test(line)) {
      violations.push({
        file: fileLabel,
        line: idx + 1,
        snippet: line.trim(),
        reason:
          'Hardcoded bg-white/* loses contrast in dark mode; use semantic surface/on-accent alpha tokens or annotate legitimate dark scrim overlays with semantic-token-allow-white.',
      });
    }
  });

  return violations;
}

describe('semantic token static regression gate', () => {
  it('flags hardcoded text-white and bg-white/ on semantic solid surfaces with file and line', () => {
    const sample = [
      '<a className="bg-accent-solid text-white">Action</a>',
      '<span className="rounded-full bg-white/20 px-1.5">3</span>',
      '// semantic-token-allow-white',
      '<div className="bg-primary text-white">Allowed dark scrim</div>',
    ].join('\n');

    const violations = scanSourceForSemanticTokenViolations(sample, 'sample.tsx');
    expect(violations).toHaveLength(2);
    expect(violations[0]).toMatchObject({ file: 'sample.tsx', line: 1 });
    expect(violations[1]).toMatchObject({ file: 'sample.tsx', line: 2 });
  });

  it('passes with zero violations across src/components and src/features', () => {
    const repoRoot = path.resolve(__dirname, '../..');
    const allFiles = SCAN_ROOTS.flatMap((root) => collectSourceFiles(root));
    expect(allFiles.length).toBeGreaterThan(0);

    const violations: SemanticTokenViolation[] = [];
    for (const filePath of allFiles) {
      const relative = path.relative(repoRoot, filePath);
      const content = fs.readFileSync(filePath, 'utf8');
      violations.push(...scanSourceForSemanticTokenViolations(content, relative));
    }

    if (violations.length > 0) {
      const report = violations
        .map((v) => `${v.file}:${v.line} — ${v.reason}\n  ${v.snippet}`)
        .join('\n');
      expect.fail(`Found semantic token violations:\n${report}`);
    }
  });

  it('flags undefined semantic color tokens and allows canonical @theme inline tokens', () => {
    const registry = loadRepositoryThemeColorTokens();
    expect(registry.colorTokens.has('accent-solid')).toBe(true);
    expect(registry.colorTokens.has('accent-text')).toBe(true);
    expect(registry.colorTokens.has('accent-tint')).toBe(true);
    expect(registry.colorTokens.has('destructive')).toBe(true);
    expect(registry.colorTokens.has('destructive-tint')).toBe(true);
    expect(registry.textColorTokens.has('destructive')).toBe(true);
    expect(registry.colorTokens.has('warning')).toBe(true);
    expect(registry.colorTokens.has('brand')).toBe(false);
    expect(registry.colorTokens.has('danger')).toBe(false);
    expect(registry.colorTokens.has('warning-text')).toBe(false);

    const invalidSample = [
      '<td className="text-right font-medium text-brand">+2</td>',
      '<div className="rounded-md border border-danger/30 bg-danger-tint/40">Error</div>',
      '<span className="text-caption text-warning-text">Warn</span>',
    ].join('\n');

    const invalidViolations = scanSourceForUndefinedSemanticTokens(
      invalidSample,
      'invalid-sample.tsx',
      registry,
    );
    expect(invalidViolations.map((v) => ({ line: v.line, className: v.className }))).toEqual([
      { line: 1, className: 'text-brand' },
      { line: 2, className: 'border-danger/30' },
      { line: 2, className: 'bg-danger-tint/40' },
      { line: 3, className: 'text-warning-text' },
    ]);

    const validSample = [
      '<td className="text-right font-medium text-accent-text">+2</td>',
      '<label className="border-accent-solid bg-accent-tint/40 ring-1 ring-accent-solid/40">',
      '<input className="accent-accent-solid" />',
      '<div className="border-destructive/30 bg-destructive-tint/40 text-destructive">Error</div>',
      '<span className="border-warning/40 bg-warning-tint/70 text-warning">Warn</span>',
      '<span className="bg-brand-indigo text-brand-violet hover:bg-brand-hover">Brand</span>',
    ].join('\n');

    expect(scanSourceForUndefinedSemanticTokens(validSample, 'valid-sample.tsx', registry)).toEqual(
      [],
    );

    const pathologicalSample = `\tbg-brand-${'--'.repeat(500)}!`;
    const startedAt = performance.now();
    expect(
      scanSourceForUndefinedSemanticTokens(pathologicalSample, 'pathological-sample.tsx', registry),
    ).toEqual([]);
    expect(performance.now() - startedAt).toBeLessThan(100);
  });

  it('passes with zero undefined semantic color tokens across src/components and src/features', () => {
    const repoRoot = path.resolve(__dirname, '../..');
    const registry = loadRepositoryThemeColorTokens();
    const allFiles = SCAN_ROOTS.flatMap((root) => collectSourceFiles(root));
    expect(allFiles.length).toBeGreaterThan(0);

    const violations: SemanticTokenViolation[] = [];
    for (const filePath of allFiles) {
      const relative = path.relative(repoRoot, filePath);
      const content = fs.readFileSync(filePath, 'utf8');
      violations.push(...scanSourceForUndefinedSemanticTokens(content, relative, registry));
    }

    if (violations.length > 0) {
      const report = violations
        .map((v) => `${v.file}:${v.line} [${v.className ?? ''}] — ${v.reason}\n  ${v.snippet}`)
        .join('\n');
      expect.fail(`Found undefined semantic color tokens:\n${report}`);
    }
  });
});

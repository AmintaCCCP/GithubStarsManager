import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SCAN_ROOTS = [path.resolve(__dirname, '.'), path.resolve(__dirname, '../features')];

const ALLOWLIST_MARKER = 'semantic-token-allow-white';
const SEMANTIC_SOLID_SURFACE_RE =
  /\b(?:bg-accent-solid|bg-primary|bg-destructive|bg-destructive-solid)\b/;
const HARDCODED_WHITE_CLASS_RE = /\b(?:text-white|bg-white\/)/;
const BG_WHITE_ALPHA_RE = /\bbg-white\//;

export interface SemanticTokenViolation {
  file: string;
  line: number;
  snippet: string;
  reason: string;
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
});

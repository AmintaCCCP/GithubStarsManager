import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/postcss';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const currentDir = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(currentDir, '..');
const repoRoot = resolve(srcDir, '..');
const indexCssPath = join(srcDir, 'index.css');

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.css']);
const TEST_FILE_RE = /\.test\.(?:ts|tsx)$/;

function collectNonTestSourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectNonTestSourceFiles(fullPath));
      continue;
    }
    if (!entry.isFile()) continue;
    if (TEST_FILE_RE.test(entry.name)) continue;
    const dotIndex = entry.name.lastIndexOf('.');
    if (dotIndex === -1) continue;
    if (SOURCE_EXTENSIONS.has(entry.name.slice(dotIndex))) {
      files.push(fullPath);
    }
  }
  return files;
}

describe('Tailwind v4 theme token compilation', () => {
  it('compiles rules for mapped destructive, border, surface, and accordion utilities', async () => {
    const sourceCss = readFileSync(indexCssPath, 'utf8');
    const result = await postcss([tailwindcss({ base: repoRoot })]).process(sourceCss, {
      from: indexCssPath,
    });
    const compiled = result.css;

    // text-destructive-text -> var(--destructive-text)
    expect(compiled).toMatch(/\.text-destructive-text\s*\{[^}]*color:\s*var\(--destructive-text\)/);

    // bg-border-strong -> hsl(var(--border-strong)) and sidebar resizer group-hover / group-focus-visible accent highlights
    expect(compiled).toMatch(
      /bg-border-strong[^{]*\{[^}]*background-color:\s*hsl\(var\(--border-strong\)\)/,
    );
    expect(compiled).toMatch(/group-hover\\:bg-accent-solid\\\/70/);
    expect(compiled).toMatch(/group-focus-visible\\:bg-accent-solid\\\/70/);

    // bg-raised -> var(--surface-raised)
    expect(compiled).toMatch(/\.bg-raised\s*\{[^}]*background-color:\s*var\(--surface-raised\)/);

    // animate-accordion-down & animate-accordion-up + matching @keyframes
    expect(compiled).toMatch(/animate-accordion-down[^{]*\{[^}]*animation:\s*accordionDown\b/);
    expect(compiled).toMatch(/animate-accordion-up[^{]*\{[^}]*animation:\s*accordionUp\b/);
    expect(compiled).toMatch(
      /@keyframes\s+accordionDown\s*\{[\s\S]*?var\(--radix-accordion-content-height\)/,
    );
    expect(compiled).toMatch(
      /@keyframes\s+accordionUp\s*\{[\s\S]*?var\(--radix-accordion-content-height\)/,
    );
  });

  it('does not reference unmapped bg-border-alpha-strong or bg-surface classes in source files', () => {
    const unmappedPatterns = [
      { name: 'bg-border-alpha-strong', regex: /(?<![\w-])bg-border-alpha-strong(?![\w-])/ },
      { name: 'bg-surface', regex: /(?<![\w-])bg-surface(?![\w-])/ },
    ];

    const violations: string[] = [];
    for (const filePath of collectNonTestSourceFiles(srcDir)) {
      const content = readFileSync(filePath, 'utf8');
      for (const { name, regex } of unmappedPatterns) {
        if (regex.test(content)) {
          violations.push(`${filePath.slice(repoRoot.length + 1)}: ${name}`);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});

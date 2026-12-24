import { describe, expect, it } from 'vitest';
import {
  ensureHighlightLanguage,
  highlightCode,
  highlightCodeSync,
  isHighlightLanguageRegistered,
  isSupportedHighlightLanguage,
  normalizeHighlightLanguage,
} from './highlightCore';

describe('highlightCore', () => {
  it('normalizes language aliases from MarkdownRenderer, GistDetailModal, and CitationBadge', () => {
    expect(normalizeHighlightLanguage('sh')).toBe('bash');
    expect(normalizeHighlightLanguage('zsh')).toBe('bash');
    expect(normalizeHighlightLanguage('fish')).toBe('bash');
    expect(normalizeHighlightLanguage('yml')).toBe('yaml');
    expect(normalizeHighlightLanguage('py')).toBe('python');
    expect(normalizeHighlightLanguage('js')).toBe('javascript');
    expect(normalizeHighlightLanguage('mjs')).toBe('javascript');
    expect(normalizeHighlightLanguage('cjs')).toBe('javascript');
    expect(normalizeHighlightLanguage('jsx')).toBe('javascript');
    expect(normalizeHighlightLanguage('ts')).toBe('typescript');
    expect(normalizeHighlightLanguage('tsx')).toBe('typescript');
    expect(normalizeHighlightLanguage('rb')).toBe('ruby');
    expect(normalizeHighlightLanguage('cs')).toBe('csharp');
    expect(normalizeHighlightLanguage('kt')).toBe('kotlin');
    expect(normalizeHighlightLanguage('rs')).toBe('rust');
    expect(normalizeHighlightLanguage('md')).toBe('markdown');
    expect(normalizeHighlightLanguage('mdx')).toBe('markdown');
    expect(normalizeHighlightLanguage('Dockerfile')).toBe('dockerfile');
    expect(normalizeHighlightLanguage('Text')).toBe('plaintext');
  });

  it('loads only the requested grammar on demand and caches it for synchronous highlighting', async () => {
    expect(isSupportedHighlightLanguage('json')).toBe(true);
    expect(isHighlightLanguageRegistered('json')).toBe(false);
    expect(isHighlightLanguageRegistered('rust')).toBe(false);

    expect(highlightCodeSync('{"a": 1}', 'json')).toBeNull();

    const result = await highlightCode(
      '{\n  "repositories": [\n    "https://github.com/owner/repo"\n  ]\n}',
      'json',
    );
    expect(result.language).toBe('json');
    expect(result.html).toContain('hljs-attr');
    expect(result.html).toContain('hljs-string');
    expect(isHighlightLanguageRegistered('json')).toBe(true);
    expect(isHighlightLanguageRegistered('rust')).toBe(false);

    const syncResult = highlightCodeSync('{"ok": true}', 'json');
    expect(syncResult).not.toBeNull();
    expect(syncResult?.language).toBe('json');
    expect(syncResult?.html).toContain('hljs-literal');
  });

  it('loads aliased grammars via ensureHighlightLanguage', async () => {
    const resolved = await ensureHighlightLanguage('tsx');
    expect(resolved).toBe('typescript');
    expect(isHighlightLanguageRegistered('typescript')).toBe(true);

    const highlighted = await highlightCode('const count: number = 42;', 'tsx');
    expect(highlighted.language).toBe('typescript');
    expect(highlighted.html).toContain('hljs-keyword');
  });

  it('falls back gracefully to escaped plaintext for unknown or empty languages', async () => {
    expect(isSupportedHighlightLanguage('totally-unknown-lang-xyz')).toBe(false);
    const resolved = await ensureHighlightLanguage('totally-unknown-lang-xyz');
    expect(resolved).toBeNull();

    const fallback = await highlightCode(
      '<script>alert("xss")</script>',
      'totally-unknown-lang-xyz',
    );
    expect(fallback.language).toBe('plaintext');
    expect(fallback.html).toBe('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');

    const emptyLang = await highlightCode('plain text', '');
    expect(emptyLang.language).toBe('plaintext');
    expect(emptyLang.html).toBe('plain text');
  });
});

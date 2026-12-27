import { describe, expect, it } from 'vitest';
import { detectGistPreviewKind } from './gistPreview';

describe('detectGistPreviewKind', () => {
  it('detects markdown, mermaid, and svg by file extension (case-insensitive)', () => {
    expect(detectGistPreviewKind('README.md')).toBe('markdown');
    expect(detectGistPreviewKind('guide.MARKDOWN')).toBe('markdown');
    expect(detectGistPreviewKind('flow.mmd')).toBe('mermaid');
    expect(detectGistPreviewKind('topology.mermaid')).toBe('mermaid');
    expect(detectGistPreviewKind('logo.SVG')).toBe('svg');
  });

  it('falls back to GitHub language metadata when extension is absent or generic', () => {
    expect(detectGistPreviewKind('notes', 'Markdown')).toBe('markdown');
    expect(detectGistPreviewKind('diagram.txt', 'Mermaid')).toBe('mermaid');
    expect(detectGistPreviewKind('icon', 'SVG')).toBe('svg');
  });

  it('returns null for unsupported file types', () => {
    expect(detectGistPreviewKind('script.ts', 'TypeScript')).toBeNull();
    expect(detectGistPreviewKind('config.json', 'JSON')).toBeNull();
    expect(detectGistPreviewKind('deploy.sh', 'Shell')).toBeNull();
  });
});

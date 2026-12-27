export type GistPreviewKind = 'markdown' | 'mermaid' | 'svg';

const MARKDOWN_EXTENSIONS = new Set(['md', 'markdown']);
const MERMAID_EXTENSIONS = new Set(['mmd', 'mermaid']);
const SVG_EXTENSIONS = new Set(['svg']);

function getFileExtension(filename: string): string {
  const trimmed = filename.trim();
  const lastDot = trimmed.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === trimmed.length - 1) {
    return '';
  }
  return trimmed.slice(lastDot + 1).toLowerCase();
}

/**
 * Detects whether a Gist file supports rich rendered preview based on its
 * filename extension and (as fallback) its GitHub language label.
 */
export function detectGistPreviewKind(
  filename: string,
  language?: string | null,
): GistPreviewKind | null {
  const ext = getFileExtension(filename);
  if (MARKDOWN_EXTENSIONS.has(ext)) return 'markdown';
  if (MERMAID_EXTENSIONS.has(ext)) return 'mermaid';
  if (SVG_EXTENSIONS.has(ext)) return 'svg';

  const normalizedLang = (language ?? '').trim().toLowerCase();
  if (normalizedLang === 'markdown' || normalizedLang === 'md') return 'markdown';
  if (normalizedLang === 'mermaid') return 'mermaid';
  if (normalizedLang === 'svg') return 'svg';

  return null;
}

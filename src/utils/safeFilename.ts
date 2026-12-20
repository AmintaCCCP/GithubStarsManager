/**
 * Rejects path separators, parent-directory traversal, percent-encoding,
 * query/fragment delimiters, control characters, and empty/whitespace-only names.
 */
export function isSafeSingleSegmentFilename(filename: string): boolean {
  if (typeof filename !== 'string') return false;
  if (filename.length === 0 || filename.trim().length === 0) return false;
  if (filename === '.' || filename === '..' || filename.includes('..')) return false;
  if (/[\\/%?#]/.test(filename)) return false;
  for (let i = 0; i < filename.length; i += 1) {
    const code = filename.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  return true;
}

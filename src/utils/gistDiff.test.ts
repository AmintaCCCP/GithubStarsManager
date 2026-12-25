import { describe, expect, it } from 'vitest';
import { MAX_DIFF_BYTES_PER_SIDE, MAX_DIFF_LINES_PER_SIDE, computeLineDiff } from './gistDiff';

describe('computeLineDiff', () => {
  it('handles identical content with zero additions and deletions', () => {
    const result = computeLineDiff('line1\nline2\n', 'line1\nline2\n');
    expect(result.truncated).toBe(false);
    expect(result.additions).toBe(0);
    expect(result.deletions).toBe(0);
    expect(result.unified).toHaveLength(2);
    expect(result.split).toHaveLength(2);
  });

  it('computes additions, deletions, and aligned split/unified rows', () => {
    const oldText = 'const a = 1;\nconst b = 2;\nconst c = 3;\n';
    const newText = 'const a = 1;\nconst b = 20;\nconst d = 4;\nconst c = 3;\n';
    const result = computeLineDiff(oldText, newText);

    expect(result.truncated).toBe(false);
    expect(result.additions).toBe(2);
    expect(result.deletions).toBe(1);
    expect(result.unified.some((l) => l.type === 'removed' && l.content === 'const b = 2;')).toBe(
      true,
    );
    expect(result.unified.some((l) => l.type === 'added' && l.content === 'const b = 20;')).toBe(
      true,
    );
    expect(result.split.length).toBeGreaterThanOrEqual(4);
  });

  it('truncates gracefully when line count or byte size exceeds safe limits', () => {
    const hugeLines = Array.from(
      { length: MAX_DIFF_LINES_PER_SIDE + 5 },
      (_, i) => `row-${i}`,
    ).join('\n');
    const lineTrunc = computeLineDiff('', hugeLines);
    expect(lineTrunc.truncated).toBe(true);
    expect(lineTrunc.truncationReason).toBe('line_limit');

    const hugeBytes = 'x'.repeat(MAX_DIFF_BYTES_PER_SIDE + 10);
    const sizeTrunc = computeLineDiff('', hugeBytes);
    expect(sizeTrunc.truncated).toBe(true);
    expect(sizeTrunc.truncationReason).toBe('size_limit');
  });
});

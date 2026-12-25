export const MAX_DIFF_LINES_PER_SIDE = 2500;
export const MAX_DIFF_BYTES_PER_SIDE = 256 * 1024;

export type DiffLineType = 'context' | 'added' | 'removed';

export interface UnifiedDiffLine {
  type: DiffLineType;
  content: string;
  oldLineNumber: number | null;
  newLineNumber: number | null;
}

export interface SplitDiffCell {
  type: DiffLineType | 'empty';
  content: string;
  lineNumber: number | null;
}

export interface SplitDiffRow {
  left: SplitDiffCell;
  right: SplitDiffCell;
}

export interface GistDiffResult {
  unified: UnifiedDiffLine[];
  split: SplitDiffRow[];
  additions: number;
  deletions: number;
  truncated: boolean;
  truncationReason?: 'line_limit' | 'size_limit';
}

const splitLines = (text: string): string[] => {
  if (!text) return [];
  const normalized = text.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
};

/**
 * Lightweight zero-dependency line-level diff using Myers / LCS with
 * common prefix/suffix trimming and large-file truncation guard.
 */
export function computeLineDiff(oldText: string, newText: string): GistDiffResult {
  const safeOld = oldText ?? '';
  const safeNew = newText ?? '';

  if (safeOld.length > MAX_DIFF_BYTES_PER_SIDE || safeNew.length > MAX_DIFF_BYTES_PER_SIDE) {
    return {
      unified: [],
      split: [],
      additions: 0,
      deletions: 0,
      truncated: true,
      truncationReason: 'size_limit',
    };
  }

  const oldLines = splitLines(safeOld);
  const newLines = splitLines(safeNew);

  if (oldLines.length > MAX_DIFF_LINES_PER_SIDE || newLines.length > MAX_DIFF_LINES_PER_SIDE) {
    return {
      unified: [],
      split: [],
      additions: 0,
      deletions: 0,
      truncated: true,
      truncationReason: 'line_limit',
    };
  }

  // Trim common prefix and suffix to keep DP matrix minimal
  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }

  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (oldEnd > prefix && newEnd > prefix && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }

  const unified: UnifiedDiffLine[] = [];
  for (let i = 0; i < prefix; i++) {
    unified.push({
      type: 'context',
      content: oldLines[i],
      oldLineNumber: i + 1,
      newLineNumber: i + 1,
    });
  }

  const midOld = oldLines.slice(prefix, oldEnd);
  const midNew = newLines.slice(prefix, newEnd);
  const m = midOld.length;
  const n = midNew.length;

  let additions = 0;
  let deletions = 0;

  if (m === 0 && n > 0) {
    for (let j = 0; j < n; j++) {
      unified.push({
        type: 'added',
        content: midNew[j],
        oldLineNumber: null,
        newLineNumber: prefix + j + 1,
      });
      additions++;
    }
  } else if (n === 0 && m > 0) {
    for (let i = 0; i < m; i++) {
      unified.push({
        type: 'removed',
        content: midOld[i],
        oldLineNumber: prefix + i + 1,
        newLineNumber: null,
      });
      deletions++;
    }
  } else if (m > 0 && n > 0) {
    // Guard against huge quadratic DP (m * n > 4_000_000): fall back to block diff
    if (m * n > 4_000_000) {
      for (let i = 0; i < m; i++) {
        unified.push({
          type: 'removed',
          content: midOld[i],
          oldLineNumber: prefix + i + 1,
          newLineNumber: null,
        });
        deletions++;
      }
      for (let j = 0; j < n; j++) {
        unified.push({
          type: 'added',
          content: midNew[j],
          oldLineNumber: null,
          newLineNumber: prefix + j + 1,
        });
        additions++;
      }
    } else {
      const cols = n + 1;
      const dp = new Int32Array((m + 1) * cols);

      for (let i = m - 1; i >= 0; i--) {
        const rowOffset = i * cols;
        const nextRowOffset = (i + 1) * cols;
        for (let j = n - 1; j >= 0; j--) {
          if (midOld[i] === midNew[j]) {
            dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
          } else {
            const down = dp[nextRowOffset + j];
            const right = dp[rowOffset + j + 1];
            dp[rowOffset + j] = down >= right ? down : right;
          }
        }
      }

      let i = 0;
      let j = 0;
      while (i < m && j < n) {
        if (midOld[i] === midNew[j]) {
          unified.push({
            type: 'context',
            content: midOld[i],
            oldLineNumber: prefix + i + 1,
            newLineNumber: prefix + j + 1,
          });
          i++;
          j++;
        } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
          unified.push({
            type: 'removed',
            content: midOld[i],
            oldLineNumber: prefix + i + 1,
            newLineNumber: null,
          });
          deletions++;
          i++;
        } else {
          unified.push({
            type: 'added',
            content: midNew[j],
            oldLineNumber: null,
            newLineNumber: prefix + j + 1,
          });
          additions++;
          j++;
        }
      }
      while (i < m) {
        unified.push({
          type: 'removed',
          content: midOld[i],
          oldLineNumber: prefix + i + 1,
          newLineNumber: null,
        });
        deletions++;
        i++;
      }
      while (j < n) {
        unified.push({
          type: 'added',
          content: midNew[j],
          oldLineNumber: null,
          newLineNumber: prefix + j + 1,
        });
        additions++;
        j++;
      }
    }
  }

  for (let offset = 0; oldEnd + offset < oldLines.length; offset++) {
    unified.push({
      type: 'context',
      content: oldLines[oldEnd + offset],
      oldLineNumber: oldEnd + offset + 1,
      newLineNumber: newEnd + offset + 1,
    });
  }

  const split = buildSplitRows(unified);
  return {
    unified,
    split,
    additions,
    deletions,
    truncated: false,
  };
}

function buildSplitRows(unified: UnifiedDiffLine[]): SplitDiffRow[] {
  const rows: SplitDiffRow[] = [];
  let idx = 0;

  while (idx < unified.length) {
    const line = unified[idx];
    if (line.type === 'context') {
      rows.push({
        left: { type: 'context', content: line.content, lineNumber: line.oldLineNumber },
        right: { type: 'context', content: line.content, lineNumber: line.newLineNumber },
      });
      idx++;
      continue;
    }

    const removedBatch: UnifiedDiffLine[] = [];
    const addedBatch: UnifiedDiffLine[] = [];
    while (idx < unified.length && unified[idx].type !== 'context') {
      if (unified[idx].type === 'removed') {
        removedBatch.push(unified[idx]);
      } else {
        addedBatch.push(unified[idx]);
      }
      idx++;
    }

    const maxLen = Math.max(removedBatch.length, addedBatch.length);
    for (let k = 0; k < maxLen; k++) {
      const rem = removedBatch[k];
      const add = addedBatch[k];
      rows.push({
        left: rem
          ? { type: 'removed', content: rem.content, lineNumber: rem.oldLineNumber }
          : { type: 'empty', content: '', lineNumber: null },
        right: add
          ? { type: 'added', content: add.content, lineNumber: add.newLineNumber }
          : { type: 'empty', content: '', lineNumber: null },
      });
    }
  }

  return rows;
}

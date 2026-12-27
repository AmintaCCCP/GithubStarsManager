import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ForkDiffPreviewPanel } from './ForkDiffPreviewPanel';
import type { ForkSyncDiffPreview } from '../../../types';

const samplePreview: ForkSyncDiffPreview = {
  commits: [
    {
      sha: 'abcdef1234567890',
      shortSha: 'abcdef1',
      message: 'feat: update workflow trigger',
      author: 'octocat',
      date: '2026-08-01T00:00:00Z',
      htmlUrl: 'https://github.com/upstream/repo/commit/abcdef1234567890',
    },
    {
      sha: '1234567890abcdef',
      shortSha: '1234567',
      message: 'fix: handle edge case',
      author: 'alice',
    },
  ],
  totalCommits: 4,
  commitsTruncated: true,
  files: [
    {
      filename: '.github/workflows/ci.yml',
      status: 'modified',
      additions: 18,
      deletions: 4,
      changes: 22,
      isWorkflow: true,
    },
    {
      filename: 'src/core/legacy-cache.ts',
      status: 'removed',
      additions: 0,
      deletions: 86,
      changes: 86,
    },
  ],
  totalFiles: 6,
  filesTruncated: true,
};

describe('ForkDiffPreviewPanel', () => {
  it('renders files and commits tabs, workflow highlight badge, and truncation hints', async () => {
    const user = userEvent.setup();
    render(<ForkDiffPreviewPanel diffPreview={samplePreview} language="zh" />);

    expect(screen.getByText('差异预览')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '变更文件 (6)' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByText('.github/workflows/ci.yml')).toBeInTheDocument();
    expect(screen.getByText('工作流')).toBeInTheDocument();
    expect(screen.getByText('+18')).toBeInTheDocument();
    expect(screen.getByText('-4')).toBeInTheDocument();
    expect(screen.getByText('src/core/legacy-cache.ts')).toBeInTheDocument();
    expect(screen.getByText('删除')).toBeInTheDocument();
    expect(screen.getByText(/仅展示前 2 \/ 6 个变更文件/)).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: '上游提交 (4)' }));
    expect(screen.getByText('feat: update workflow trigger')).toBeInTheDocument();
    expect(screen.getByText('abcdef1')).toBeInTheDocument();
    expect(screen.getByText('octocat')).toBeInTheDocument();
    expect(screen.getByText(/仅展示最近 2 \/ 4 条上游提交/)).toBeInTheDocument();
  });

  it('prompts user to re-check when diffPreview is missing on legacy snapshot', async () => {
    const user = userEvent.setup();
    const onRetryCheck = vi.fn();
    render(
      <ForkDiffPreviewPanel diffPreview={undefined} language="zh" onRetryCheck={onRetryCheck} />,
    );

    expect(screen.getByText(/当前为旧版缓存快照/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '重新检查' }));
    expect(onRetryCheck).toHaveBeenCalledOnce();
  });
});

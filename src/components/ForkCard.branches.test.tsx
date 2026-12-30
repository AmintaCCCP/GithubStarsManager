import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ForkCard from './ForkCard';
import {
  classifyCompareResponse,
  enrichForkSyncResult,
} from '../features/forks/application/forkSyncClassification';
import type { ForkRepo } from '../types';
import type { ForkSyncSnapshot } from '../store/slices/timelineSlice';

const baseFork: ForkRepo & { trackedBranches?: string[] } = {
  id: 501,
  name: 'demo-fork',
  full_name: 'me/demo-fork',
  description: 'A fork repository',
  html_url: 'https://github.com/me/demo-fork',
  stargazers_count: 10,
  forks_count: 0,
  forks: 0,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-06-10T08:00:00Z',
  pushed_at: '2026-06-10T08:00:00Z',
  owner: { login: 'me', avatar_url: '' },
  default_branch: 'main',
  fork: true,
  archived: false,
  parent: {
    id: 999,
    name: 'demo-fork',
    full_name: 'upstream/demo-fork',
    html_url: 'https://github.com/upstream/demo-fork',
  },
  source: {
    id: 999,
    name: 'demo-fork',
    full_name: 'upstream/demo-fork',
    description: 'Upstream repo',
    html_url: 'https://github.com/upstream/demo-fork',
    stargazers_count: 100,
    forks_count: 20,
    updated_at: '2026-06-10T08:00:00Z',
    owner: { login: 'upstream', avatar_url: '' },
  },
  trackedBranches: ['dev', 'gone-branch', 'ahead-branch'],
};

const makeSnapshot = (
  status: 'identical' | 'ahead' | 'behind' | 'upstream_missing',
  checkedBranch = 'main',
): ForkSyncSnapshot => {
  const checkedAt = '2026-06-10T08:00:00.000Z';
  const raw = classifyCompareResponse(
    {
      status: status === 'upstream_missing' ? 'identical' : status,
      behind_by: status === 'behind' ? 3 : 0,
      ahead_by: status === 'ahead' ? 2 : 0,
    },
    { parentFullName: 'upstream/demo-fork' },
  );
  const enriched = enrichForkSyncResult(raw, baseFork) ?? raw;
  return {
    ...enriched,
    status,
    checkedAt,
    checkedBranch,
  };
};

describe('ForkCard standalone branch management & quick unpin', () => {
  it('enables standalone Manage Branches button even when default branch is identical', async () => {
    const user = userEvent.setup();
    const onManageBranches = vi.fn();

    render(
      <ForkCard
        fork={baseFork}
        isUnread={false}
        isWorkflowsExpanded={false}
        onToggleWorkflows={vi.fn()}
        onSyncUpstream={vi.fn()}
        onMarkAsRead={vi.fn()}
        onRunWorkflow={vi.fn()}
        workflows={[]}
        isLoadingWorkflows={false}
        isSyncing={false}
        syncResult={makeSnapshot('identical')}
        trackedBranches={[]}
        onManageBranches={onManageBranches}
        onUnpinBranch={vi.fn()}
        language="zh"
      />,
    );

    const manageBtn = screen.getByRole('button', { name: /管理分支/ });
    expect(manageBtn).toBeEnabled();
    await user.click(manageBtn);
    expect(onManageBranches).toHaveBeenCalledTimes(1);
  });

  it('disables pinned row sync for identical/ahead/upstream_missing while allowing one-click unpin on upstream_missing', async () => {
    const user = userEvent.setup();
    const onUnpinBranch = vi.fn();
    const onSyncBranch = vi.fn();

    render(
      <ForkCard
        fork={baseFork}
        isUnread={false}
        isWorkflowsExpanded={false}
        onToggleWorkflows={vi.fn()}
        onSyncUpstream={vi.fn()}
        onMarkAsRead={vi.fn()}
        onRunWorkflow={vi.fn()}
        workflows={[]}
        isLoadingWorkflows={false}
        isSyncing={false}
        syncResult={makeSnapshot('identical')}
        trackedBranches={['dev', 'ahead-branch', 'gone-branch', 'behind-branch']}
        branchSnapshots={{
          dev: makeSnapshot('identical'),
          'ahead-branch': makeSnapshot('ahead'),
          'gone-branch': makeSnapshot('upstream_missing'),
          'behind-branch': makeSnapshot('behind'),
        }}
        onSyncBranch={onSyncBranch}
        onManageBranches={vi.fn()}
        onUnpinBranch={onUnpinBranch}
        language="zh"
      />,
    );

    // Non-syncable pinned rows must have disabled sync buttons; behind row must be enabled
    const getRowSyncButton = (branch: string) => {
      const labelEl = screen.getByText(branch);
      const row = labelEl.closest('div.flex.items-center.justify-between') as HTMLElement;
      expect(row).toBeTruthy();
      const buttons = Array.from(row.querySelectorAll('button'));
      const syncBtn = buttons.find((btn) => btn.textContent?.includes('更新分支'));
      expect(syncBtn).toBeTruthy();
      return syncBtn as HTMLButtonElement;
    };

    expect(getRowSyncButton('dev')).toBeDisabled();
    expect(getRowSyncButton('ahead-branch')).toBeDisabled();
    expect(getRowSyncButton('gone-branch')).toBeDisabled();
    expect(getRowSyncButton('behind-branch')).toBeEnabled();

    // Unpin button for upstream_missing branch is enabled and calls onUnpinBranch
    const unpinBtn = screen.getByRole('button', { name: /取消钉选.*gone-branch/ });
    expect(unpinBtn).toBeEnabled();
    await user.click(unpinBtn);
    expect(onUnpinBranch).toHaveBeenCalledWith('gone-branch');
  });
});

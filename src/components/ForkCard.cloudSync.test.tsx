import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ForkRepo, WorkflowDefinition } from '../types';
import ForkCard from './ForkCard';

vi.mock('../features/forks/components/ForkCloudSyncModal', () => ({
  ForkCloudSyncModal: ({
    isOpen,
    fork,
    onWorkflowChanged,
  }: {
    isOpen: boolean;
    fork?: ForkRepo | null;
    onWorkflowChanged?: (change: {
      forkId: number;
      action: 'installed' | 'updated' | 'uninstalled';
    }) => void;
  }) =>
    isOpen ? (
      <div data-testid="mock-cloud-sync-modal">
        <span>{fork?.full_name}</span>
        <button
          type="button"
          data-testid="mock-install-trigger"
          onClick={() => fork && onWorkflowChanged?.({ forkId: fork.id, action: 'installed' })}
        >
          install
        </button>
      </div>
    ) : null,
}));

function makeFork(overrides: Partial<ForkRepo> = {}): ForkRepo {
  return {
    id: 42,
    name: 'vite',
    full_name: 'AmintaCCCP/vite',
    description: null,
    html_url: 'https://github.com/AmintaCCCP/vite',
    stargazers_count: 10,
    forks_count: 0,
    forks: 0,
    language: 'TypeScript',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    pushed_at: '2026-01-01T00:00:00Z',
    owner: { login: 'AmintaCCCP', avatar_url: '' },
    fork: true,
    default_branch: 'main',
    archived: false,
    source: {
      id: 100,
      name: 'vite',
      full_name: 'vitejs/vite',
      description: null,
      html_url: 'https://github.com/vitejs/vite',
      stargazers_count: 1000,
      forks_count: 100,
      updated_at: '2026-01-01T00:00:00Z',
      default_branch: 'main',
      archived: false,
      owner: { login: 'vitejs', avatar_url: '' },
    },
    parent: {
      id: 100,
      name: 'vite',
      full_name: 'vitejs/vite',
      html_url: 'https://github.com/vitejs/vite',
      default_branch: 'main',
      archived: false,
    },
    ...overrides,
  };
}

describe('ForkCard cloud sync integration', () => {
  it('shows enabled cloud sync badge when managed workflow is active and opens modal on click', () => {
    const workflows: WorkflowDefinition[] = [
      {
        id: 1,
        name: 'GSM Sync Upstream',
        path: '.github/workflows/gsm-sync-upstream.yml',
        state: 'active',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        url: 'https://api.github.com/repos/AmintaCCCP/vite/actions/workflows/1',
        html_url: 'https://github.com/AmintaCCCP/vite/actions/workflows/gsm-sync-upstream.yml',
        badge_url: 'https://github.com/AmintaCCCP/vite/workflows/GSM/badge.svg',
      },
    ];

    render(
      <ForkCard
        fork={makeFork()}
        isUnread={false}
        isWorkflowsExpanded
        onToggleWorkflows={vi.fn()}
        onSyncUpstream={vi.fn()}
        onMarkAsRead={vi.fn()}
        onRunWorkflow={vi.fn()}
        workflows={workflows}
        isLoadingWorkflows={false}
        isSyncing={false}
        language="en"
      />,
    );

    const badge = screen.getByTestId('fork-card-cloud-sync-badge');
    expect(badge.textContent).toContain('云端托管已启用');

    fireEvent.click(badge);
    expect(screen.getByTestId('mock-cloud-sync-modal')).toBeInTheDocument();
  });

  it('shows disabled cloud sync badge when managed workflow is disabled_fork', () => {
    const workflows: WorkflowDefinition[] = [
      {
        id: 1,
        name: 'GSM Sync Upstream',
        path: '.github/workflows/gsm-sync-upstream.yml',
        state: 'disabled_fork',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        url: 'https://api.github.com/repos/AmintaCCCP/vite/actions/workflows/1',
        html_url: 'https://github.com/AmintaCCCP/vite/actions/workflows/gsm-sync-upstream.yml',
        badge_url: 'https://github.com/AmintaCCCP/vite/workflows/GSM/badge.svg',
      },
    ];

    render(
      <ForkCard
        fork={makeFork()}
        isUnread={false}
        isWorkflowsExpanded={false}
        onToggleWorkflows={vi.fn()}
        onSyncUpstream={vi.fn()}
        onMarkAsRead={vi.fn()}
        onRunWorkflow={vi.fn()}
        workflows={workflows}
        isLoadingWorkflows={false}
        isSyncing={false}
        language="zh"
      />,
    );

    expect(screen.getByTestId('fork-card-cloud-sync-badge').textContent).toContain(
      '云端托管已禁用',
    );
  });

  it('updates badge immediately after installing from empty workflows state and triggers refresh', () => {
    const onRetryWorkflows = vi.fn();

    render(
      <ForkCard
        fork={makeFork()}
        isUnread={false}
        isWorkflowsExpanded
        onToggleWorkflows={vi.fn()}
        onSyncUpstream={vi.fn()}
        onMarkAsRead={vi.fn()}
        onRunWorkflow={vi.fn()}
        onRetryWorkflows={onRetryWorkflows}
        workflows={[]}
        isLoadingWorkflows={false}
        isSyncing={false}
        language="en"
      />,
    );

    expect(screen.queryByTestId('fork-card-cloud-sync-badge')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('fork-card-cloud-sync-btn'));
    fireEvent.click(screen.getByTestId('mock-install-trigger'));

    expect(screen.getByTestId('fork-card-cloud-sync-badge')).toBeInTheDocument();
    expect(onRetryWorkflows).toHaveBeenCalledTimes(1);
  });

  it('resets optimistic cloudSyncOverride when parent workflows prop updates', () => {
    const fork = makeFork();
    const { rerender } = render(
      <ForkCard
        fork={fork}
        isUnread={false}
        isWorkflowsExpanded
        onToggleWorkflows={vi.fn()}
        onSyncUpstream={vi.fn()}
        onMarkAsRead={vi.fn()}
        onRunWorkflow={vi.fn()}
        workflows={[]}
        isLoadingWorkflows={false}
        isSyncing={false}
        language="en"
      />,
    );

    fireEvent.click(screen.getByTestId('fork-card-cloud-sync-btn'));
    fireEvent.click(screen.getByTestId('mock-install-trigger'));
    expect(screen.getByTestId('fork-card-cloud-sync-badge')).toBeInTheDocument();

    // Parent refreshes workflows with a new array reference showing managed workflow absent
    rerender(
      <ForkCard
        fork={fork}
        isUnread={false}
        isWorkflowsExpanded
        onToggleWorkflows={vi.fn()}
        onSyncUpstream={vi.fn()}
        onMarkAsRead={vi.fn()}
        onRunWorkflow={vi.fn()}
        workflows={[]}
        isLoadingWorkflows={false}
        isSyncing={false}
        language="en"
      />,
    );

    expect(screen.queryByTestId('fork-card-cloud-sync-badge')).not.toBeInTheDocument();
  });
});

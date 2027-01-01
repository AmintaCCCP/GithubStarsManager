import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ForkRepo } from '../../../types';
import { ForkCloudSyncModal } from './ForkCloudSyncModal';
import { generateCloudSyncWorkflowYaml } from '../application/forkCloudSyncWorkflow';

const mockApi = {
  checkWorkflowScope: vi.fn(),
  getWorkflowFileContent: vi.fn(),
  getBranches: vi.fn(),
  upsertWorkflowFile: vi.fn(),
  deleteWorkflowFile: vi.fn(),
};

vi.mock('../../../services/githubApiFactory', () => ({
  createGitHubApiService: () => mockApi,
}));

const MOCK_FORKS: ForkRepo[] = [
  makeFork({ id: 1, name: 'vite', full_name: 'AmintaCCCP/vite' }),
  makeFork({
    id: 2,
    name: 'tailwindcss',
    full_name: 'AmintaCCCP/tailwindcss',
    parent: {
      id: 200,
      name: 'tailwindcss',
      full_name: 'tailwindlabs/tailwindcss',
      html_url: 'https://github.com/tailwindlabs/tailwindcss',
      default_branch: 'main',
      archived: false,
    },
  }),
  makeFork({
    id: 3,
    name: 'archived-repo',
    full_name: 'AmintaCCCP/archived-repo',
    archived: true,
  }),
];

vi.mock('../../../store/useAppStore', () => ({
  useAppStore: (selector: (state: { githubToken: string; forks: ForkRepo[] }) => unknown) =>
    selector({
      githubToken: 'ghp_test_token',
      forks: MOCK_FORKS,
    }),
}));

function makeFork(overrides: Partial<ForkRepo> = {}): ForkRepo {
  return {
    id: 1,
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

describe('ForkCloudSyncModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApi.checkWorkflowScope.mockResolvedValue({
      status: 'granted',
      scopes: ['repo', 'workflow'],
    });
    mockApi.getBranches.mockResolvedValue(['main', 'dev']);
    mockApi.getWorkflowFileContent.mockResolvedValue({
      exists: false,
      path: '.github/workflows/gsm-sync-upstream.yml',
      sha: null,
      content: null,
      htmlUrl: null,
    });
    mockApi.upsertWorkflowFile.mockResolvedValue({
      path: '.github/workflows/gsm-sync-upstream.yml',
      sha: 'newsha123',
      htmlUrl:
        'https://github.com/AmintaCCCP/vite/blob/main/.github/workflows/gsm-sync-upstream.yml',
      commitSha: 'commit123',
    });
    mockApi.deleteWorkflowFile.mockResolvedValue(undefined);
  });

  it('renders live YAML & diff preview and installs workflow on click', async () => {
    const fork = makeFork();
    const onWorkflowChanged = vi.fn();

    render(
      <ForkCloudSyncModal
        isOpen
        onClose={vi.fn()}
        initialMode="single"
        fork={fork}
        onWorkflowChanged={onWorkflowChanged}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('cloud-sync-scope-granted')).toBeInTheDocument();
    });

    expect(screen.getByTestId('cloud-sync-diff-viewer').textContent).toContain(
      'upstream_repository: vitejs/vite',
    );
    expect(screen.getByTestId('cloud-sync-diff-viewer').textContent).toContain(
      'conflict_strategy: create_pr',
    );

    // Toggle conflict strategy to skip_on_conflict and verify preview updates immediately
    const skipRadio = screen.getByDisplayValue('skip_on_conflict');
    fireEvent.click(skipRadio);
    expect(screen.getByTestId('cloud-sync-diff-viewer').textContent).toContain(
      'conflict_strategy: skip_on_conflict',
    );
    expect(screen.getByTestId('cloud-sync-diff-viewer').textContent).not.toContain(
      'pull-requests: write',
    );

    // Submit installation
    fireEvent.click(screen.getByTestId('cloud-sync-submit-btn'));
    await waitFor(() => {
      expect(mockApi.upsertWorkflowFile).toHaveBeenCalledTimes(1);
    });
    expect(onWorkflowChanged).toHaveBeenCalledWith({ forkId: 1, action: 'installed' });
    expect(screen.getByTestId('cloud-sync-success')).toBeInTheDocument();
  });

  it('loads existing remote workflow, displays update diff, and supports safe uninstall', async () => {
    const fork = makeFork();
    const existingYaml = generateCloudSyncWorkflowYaml({
      upstreamRepository: 'vitejs/vite',
      targetBranch: 'main',
      cron: '0 */6 * * *',
      conflictStrategy: 'skip_on_conflict',
    });
    mockApi.getWorkflowFileContent.mockResolvedValue({
      exists: true,
      path: '.github/workflows/gsm-sync-upstream.yml',
      sha: 'existing-sha-1',
      content: existingYaml,
      htmlUrl: null,
    });
    const onWorkflowChanged = vi.fn();

    render(
      <ForkCloudSyncModal
        isOpen
        onClose={vi.fn()}
        initialMode="single"
        fork={fork}
        onWorkflowChanged={onWorkflowChanged}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('cloud-sync-uninstall-btn')).toBeInTheDocument();
    });

    // Two-step uninstall confirmation
    fireEvent.click(screen.getByTestId('cloud-sync-uninstall-btn'));
    expect(mockApi.deleteWorkflowFile).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('cloud-sync-uninstall-btn'));
    await waitFor(() => {
      expect(mockApi.deleteWorkflowFile).toHaveBeenCalledWith(
        'AmintaCCCP',
        'vite',
        '.github/workflows/gsm-sync-upstream.yml',
        expect.objectContaining({ sha: 'existing-sha-1', branch: 'main' }),
      );
    });
    expect(onWorkflowChanged).toHaveBeenCalledWith({ forkId: 1, action: 'uninstalled' });
  });

  it('blocks install and shows guidance when PAT lacks workflow scope', async () => {
    mockApi.checkWorkflowScope.mockResolvedValue({
      status: 'missing',
      scopes: ['repo'],
    });
    const fork = makeFork();

    render(<ForkCloudSyncModal isOpen onClose={vi.fn()} initialMode="single" fork={fork} />);

    await waitFor(() => {
      expect(screen.getByTestId('cloud-sync-scope-missing')).toBeInTheDocument();
    });
    expect(screen.getByTestId('cloud-sync-submit-btn')).toBeDisabled();
  });

  it('allows Fine-grained PAT (unknown scope) to submit without false blocking', async () => {
    mockApi.checkWorkflowScope.mockResolvedValue({
      status: 'unknown',
      scopes: null,
    });
    const fork = makeFork();

    render(<ForkCloudSyncModal isOpen onClose={vi.fn()} initialMode="single" fork={fork} />);

    await waitFor(() => {
      expect(screen.getByTestId('cloud-sync-scope-unknown')).toBeInTheDocument();
    });
    expect(screen.getByTestId('cloud-sync-submit-btn')).not.toBeDisabled();
  });

  it('deploys in batch mode across eligible forks and excludes archived forks', async () => {
    const onWorkflowChanged = vi.fn();

    render(
      <ForkCloudSyncModal
        isOpen
        onClose={vi.fn()}
        initialMode="batch"
        onWorkflowChanged={onWorkflowChanged}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('cloud-sync-scope-granted')).toBeInTheDocument();
    });

    // Should list 2 eligible forks (vite, tailwindcss) and exclude archived-repo
    expect(screen.getByText('AmintaCCCP/vite')).toBeInTheDocument();
    expect(screen.getByText('AmintaCCCP/tailwindcss')).toBeInTheDocument();
    expect(screen.queryByText('AmintaCCCP/archived-repo')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('cloud-sync-batch-submit-btn'));
    await waitFor(() => {
      expect(mockApi.upsertWorkflowFile).toHaveBeenCalledTimes(2);
    });
    expect(onWorkflowChanged).toHaveBeenCalledTimes(2);
  });
});

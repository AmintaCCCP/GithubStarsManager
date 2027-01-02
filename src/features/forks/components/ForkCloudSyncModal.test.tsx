import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ForkRepo } from '../../../types';
import { DialogProvider } from '../../../hooks/useDialog';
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
      'UPSTREAM_REPO: vitejs/vite',
    );
    expect(screen.getByTestId('cloud-sync-diff-viewer').textContent).toContain(
      'CONFLICT_STRATEGY: create_pr',
    );

    // Toggle conflict strategy to skip_on_conflict and verify preview updates immediately
    const skipRadio = screen.getByDisplayValue('skip_on_conflict');
    fireEvent.click(skipRadio);
    expect(screen.getByTestId('cloud-sync-diff-viewer').textContent).toContain(
      'CONFLICT_STRATEGY: skip_on_conflict',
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

  it('does not let a late remote backfill overwrite edits made while loading', async () => {
    let resolveRemote: (value: unknown) => void = () => undefined;
    const remotePromise = new Promise((resolve) => {
      resolveRemote = resolve;
    });
    mockApi.getWorkflowFileContent.mockReturnValue(remotePromise);
    const existingYaml = generateCloudSyncWorkflowYaml({
      upstreamRepository: 'vitejs/vite',
      targetBranch: 'main',
      cron: '0 */6 * * *',
      conflictStrategy: 'create_pr',
    });

    render(<ForkCloudSyncModal isOpen onClose={vi.fn()} initialMode="single" fork={makeFork()} />);

    await waitFor(() => {
      expect(screen.getByTestId('cloud-sync-scope-granted')).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(mockApi.getWorkflowFileContent).toHaveBeenCalled();
    });

    fireEvent.click(screen.getByDisplayValue('skip_on_conflict'));
    resolveRemote({
      exists: true,
      path: '.github/workflows/gsm-sync-upstream.yml',
      sha: 'late-sha',
      content: existingYaml,
      htmlUrl: null,
    });

    await waitFor(() => {
      expect(screen.getByTestId('cloud-sync-uninstall-btn')).toBeInTheDocument();
    });
    const diffText = screen.getByTestId('cloud-sync-diff-viewer').textContent;
    expect(diffText).toContain('+          CONFLICT_STRATEGY: skip_on_conflict');
    expect(diffText).not.toContain('+          CONFLICT_STRATEGY: create_pr');
    expect(diffText).toContain("+    - cron: '0 0 * * *'");
    expect(diffText).not.toContain("+    - cron: '0 */6 * * *'");
  });

  it('requires a fresh uninstall confirmation after a successful update changes the remote sha', async () => {
    const existingYaml = generateCloudSyncWorkflowYaml({
      upstreamRepository: 'vitejs/vite',
      targetBranch: 'main',
      cron: '0 0 * * *',
      conflictStrategy: 'create_pr',
    });
    mockApi.getWorkflowFileContent.mockResolvedValue({
      exists: true,
      path: '.github/workflows/gsm-sync-upstream.yml',
      sha: 'existing-sha-1',
      content: existingYaml,
      htmlUrl: null,
    });

    render(<ForkCloudSyncModal isOpen onClose={vi.fn()} initialMode="single" fork={makeFork()} />);

    await waitFor(() => {
      expect(screen.getByTestId('cloud-sync-uninstall-btn')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('cloud-sync-uninstall-btn'));
    expect(mockApi.deleteWorkflowFile).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('cloud-sync-submit-btn'));
    await waitFor(() => {
      expect(mockApi.upsertWorkflowFile).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.getByTestId('cloud-sync-success')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('cloud-sync-uninstall-btn'));
    expect(mockApi.deleteWorkflowFile).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('cloud-sync-uninstall-btn'));
    await waitFor(() => {
      expect(mockApi.deleteWorkflowFile).toHaveBeenCalledWith(
        'AmintaCCCP',
        'vite',
        '.github/workflows/gsm-sync-upstream.yml',
        expect.objectContaining({ sha: 'newsha123', branch: 'main' }),
      );
    });
  });

  it('surfaces remote workflow load errors, blocks submit, and retries on reload', async () => {
    mockApi.getWorkflowFileContent.mockRejectedValueOnce(new Error('network down'));

    render(<ForkCloudSyncModal isOpen onClose={vi.fn()} initialMode="single" fork={makeFork()} />);

    await waitFor(() => {
      expect(screen.getByTestId('cloud-sync-remote-error')).toBeInTheDocument();
    });
    expect(screen.getByTestId('cloud-sync-remote-error').textContent).toContain('network down');
    expect(screen.getByTestId('cloud-sync-submit-btn')).toBeDisabled();

    fireEvent.click(screen.getByTestId('cloud-sync-remote-reload-btn'));
    await waitFor(() => {
      expect(screen.queryByTestId('cloud-sync-remote-error')).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(screen.getByTestId('cloud-sync-submit-btn')).not.toBeDisabled();
    });
  });

  it('isolates batch failures and retries only failed forks', async () => {
    mockApi.upsertWorkflowFile.mockRejectedValueOnce(new Error('boom'));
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

    fireEvent.click(screen.getByTestId('cloud-sync-batch-submit-btn'));
    await waitFor(() => {
      expect(mockApi.upsertWorkflowFile).toHaveBeenCalledTimes(2);
    });
    expect(onWorkflowChanged).toHaveBeenCalledWith({ forkId: 2, action: 'installed' });
    await waitFor(() => {
      expect(screen.getByTestId('cloud-sync-batch-retry-btn')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('cloud-sync-batch-retry-btn'));
    await waitFor(() => {
      expect(mockApi.upsertWorkflowFile).toHaveBeenCalledTimes(3);
    });
    const retryCall = mockApi.upsertWorkflowFile.mock.calls[2] as unknown[];
    expect(retryCall[0]).toBe('AmintaCCCP');
    expect(retryCall[1]).toBe('vite');
    await waitFor(() => {
      expect(onWorkflowChanged).toHaveBeenCalledWith({ forkId: 1, action: 'installed' });
    });
  });

  it('uses flex-1 min-h-0 layout, border-2 radio cards, and accessible tablist/tab roles', async () => {
    render(<ForkCloudSyncModal isOpen onClose={vi.fn()} initialMode="single" fork={makeFork()} />);

    await waitFor(() => {
      expect(screen.getByTestId('cloud-sync-scope-granted')).toBeInTheDocument();
    });

    const dialog = screen.getByTestId('fork-cloud-sync-modal');
    const grid = dialog.querySelector('.grid-cols-12');
    expect(grid?.className).toContain('flex-1');
    expect(grid?.className).toContain('min-h-0');
    expect(grid?.className).not.toContain('min-h-[540px]');

    const tablists = screen.getAllByRole('tablist');
    expect(tablists.length).toBeGreaterThanOrEqual(2);
    const tabs = screen.getAllByRole('tab');
    expect(tabs.length).toBeGreaterThanOrEqual(4);
    for (const tab of tabs) {
      expect(tab).toHaveAttribute('aria-selected');
      expect(tab.className).toContain('focus-visible:ring-2');
    }

    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(2);
    for (const radio of radios) {
      expect(radio.closest('label')?.className).toContain('border-2');
    }
  });

  it('renders inline batch error details below failed rows', async () => {
    mockApi.upsertWorkflowFile.mockRejectedValueOnce(new Error('branch protection enabled'));

    render(<ForkCloudSyncModal isOpen onClose={vi.fn()} initialMode="batch" />);

    await waitFor(() => {
      expect(screen.getByTestId('cloud-sync-scope-granted')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('cloud-sync-batch-submit-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('cloud-sync-batch-error-1')).toBeInTheDocument();
    });
    const errorEl = screen.getByTestId('cloud-sync-batch-error-1');
    expect(errorEl.textContent).toContain('branch protection enabled');
    expect(errorEl).toHaveAttribute('title', expect.stringContaining('branch protection enabled'));
  });

  it('clears submitError when clicking reload on a 409 conflict', async () => {
    mockApi.upsertWorkflowFile.mockRejectedValueOnce(
      Object.assign(new Error('409 Conflict'), { status: 409 }),
    );

    render(<ForkCloudSyncModal isOpen onClose={vi.fn()} initialMode="single" fork={makeFork()} />);

    await waitFor(() => {
      expect(screen.getByTestId('cloud-sync-submit-btn')).not.toBeDisabled();
    });

    fireEvent.click(screen.getByTestId('cloud-sync-submit-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('cloud-sync-submit-error')).toBeInTheDocument();
    });

    const reloadBtn = screen
      .getByTestId('cloud-sync-submit-error')
      .querySelector('button') as HTMLButtonElement;
    expect(reloadBtn).toBeTruthy();
    fireEvent.click(reloadBtn);

    await waitFor(() => {
      expect(screen.queryByTestId('cloud-sync-submit-error')).not.toBeInTheDocument();
    });
  });

  it('shows error toast when clipboard copy fails', async () => {
    const writeText = vi.fn().mockRejectedValueOnce(new Error('clipboard denied'));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    render(
      <DialogProvider>
        <ForkCloudSyncModal isOpen onClose={vi.fn()} initialMode="single" fork={makeFork()} />
      </DialogProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('cloud-sync-copy-yaml-btn')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('cloud-sync-copy-yaml-btn'));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.getByText(/复制 YAML 失败|Failed to copy YAML/i)).toBeInTheDocument();
    });
  });
});

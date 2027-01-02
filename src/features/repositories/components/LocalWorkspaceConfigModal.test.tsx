import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DialogProvider } from '../../../hooks/useDialog';
import { LocalWorkspaceConfigModal } from './LocalWorkspaceConfigModal';
import type { LocalWorkspacePreviewScanResult } from '../hooks/useLocalWorkspacePlugin';

const mocks = vi.hoisted(() => ({
  previewScanWorkspace: vi.fn(),
  selectDirectory: vi.fn(),
  saveWorkspaceConfig: vi.fn(),
  setConfigModalOpen: vi.fn(),
  openInEditor: vi.fn(),
  openInTerminal: vi.fn(),
  refreshGitStatus: vi.fn(),
  pullLocalRepo: vi.fn(),
  batchSyncLocalRepos: vi.fn(),
  cancelBatchSync: vi.fn(),
  clearBatchSync: vi.fn(),
  localWorkspace: null as unknown,
}));

vi.mock('../hooks/useLocalWorkspacePlugin', () => ({
  useLocalWorkspacePlugin: () => ({
    localWorkspace: mocks.localWorkspace,
    previewScanWorkspace: mocks.previewScanWorkspace,
    selectDirectory: mocks.selectDirectory,
    saveWorkspaceConfig: mocks.saveWorkspaceConfig,
    openInEditor: mocks.openInEditor,
    openInTerminal: mocks.openInTerminal,
    refreshGitStatus: mocks.refreshGitStatus,
    pullLocalRepo: mocks.pullLocalRepo,
    batchSyncLocalRepos: mocks.batchSyncLocalRepos,
    cancelBatchSync: mocks.cancelBatchSync,
    clearBatchSync: mocks.clearBatchSync,
    setConfigModalOpen: mocks.setConfigModalOpen,
  }),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function renderModal() {
  return render(
    <DialogProvider>
      <LocalWorkspaceConfigModal />
    </DialogProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.localWorkspace = {
    supported: true,
    initialized: true,
    isScanning: false,
    cloningRepoFullName: null,
    lastScanAt: null,
    configModalOpen: true,
    config: {
      dirs: ['/workspace-a', '/workspace-b'],
      defaultEditor: 'vscode',
      customEditorCommand: '',
      defaultTerminal: 'default',
      cloneProtocol: 'https',
    },
    repoPathMap: {},
    detectedEditors: [],
    detectedTerminals: [],
  };
});

afterEach(() => {
  cleanup();
});

describe('LocalWorkspaceConfigModal', () => {
  it('discards a stale preview scan result after the draft roots change', async () => {
    const pending = deferred<LocalWorkspacePreviewScanResult>();
    mocks.previewScanWorkspace.mockReturnValue(pending.promise);

    renderModal();

    fireEvent.click(screen.getByTestId('local-workspace-preview-btn'));
    expect(mocks.previewScanWorkspace).toHaveBeenCalledWith(['/workspace-a', '/workspace-b']);

    fireEvent.click(screen.getAllByRole('button', { name: '移除目录' })[0]);

    await act(async () => {
      pending.resolve({
        success: true,
        matches: [
          {
            repoFullName: 'acme/demo',
            path: '/workspace-a/demo',
            branch: 'main',
            remoteUrl: 'https://github.com/acme/demo.git',
            scannedAt: 1,
          },
        ],
        rootStatuses: [],
        invalidRoots: [],
      });
    });

    expect(screen.getByTestId('local-workspace-preview-summary').textContent).toContain(
      '已匹配 0 个本地 Git 仓库',
    );
    expect(screen.queryByText(/当前草稿可发现/)).toBeNull();
  });

  it('merges the pending manual path on save and keeps the draft open when saving fails', async () => {
    mocks.saveWorkspaceConfig.mockResolvedValue(null);

    renderModal();

    fireEvent.change(screen.getByTestId('local-workspace-manual-input'), {
      target: { value: '  ~/workspace-c  ' },
    });
    fireEvent.click(screen.getByTestId('local-workspace-save-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('local-workspace-inline-error')).toBeInTheDocument();
    });
    expect(mocks.saveWorkspaceConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        dirs: ['/workspace-a', '/workspace-b', '~/workspace-c'],
      }),
    );
    expect(mocks.setConfigModalOpen).not.toHaveBeenCalledWith(false);
    expect(screen.getByText('~/workspace-c')).toBeInTheDocument();
  });

  it('exposes programmatic accessible names for editor, terminal, and manual path inputs', () => {
    renderModal();

    expect(screen.getByLabelText(/默认编辑器|Preferred editor/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/默认终端|Preferred terminal/i)).toBeInTheDocument();

    const manualInput = screen.getByLabelText(/本地工作区目录路径|Local workspace folder path/i);
    const describedBy = manualInput.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)).not.toBeNull();
  });

  it('preserves in-progress draft and preview results when localWorkspace.config refreshes while open', async () => {
    mocks.previewScanWorkspace.mockResolvedValue({
      success: true,
      matches: [
        {
          repoFullName: 'acme/demo',
          path: '/workspace-a/demo',
          branch: 'main',
          remoteUrl: 'https://github.com/acme/demo.git',
          scannedAt: 1,
        },
      ],
      rootStatuses: [],
      invalidRoots: [],
    });

    const { rerender } = renderModal();

    fireEvent.change(screen.getByTestId('local-workspace-manual-input'), {
      target: { value: '~/draft-root' },
    });
    fireEvent.click(screen.getByTestId('local-workspace-preview-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('local-workspace-preview-summary').textContent).toContain('1');
    });

    // External config refresh arrives while modal stays open
    mocks.localWorkspace = {
      ...(mocks.localWorkspace as Record<string, unknown>),
      config: {
        dirs: ['/refreshed-root'],
        defaultEditor: 'cursor',
        customEditorCommand: '',
        defaultTerminal: 'default',
        cloneProtocol: 'https',
      },
    };
    rerender(
      <DialogProvider>
        <LocalWorkspaceConfigModal />
      </DialogProvider>,
    );

    expect(screen.getByTestId('local-workspace-manual-input')).toHaveValue('~/draft-root');
    expect(screen.getByText('/workspace-a')).toBeInTheDocument();
    expect(screen.queryByText('/refreshed-root')).not.toBeInTheDocument();
    expect(screen.getByTestId('local-workspace-preview-summary').textContent).toContain('1');
  });

  it('hydrates a clean open draft when workspace config arrives after the modal opened', async () => {
    mocks.localWorkspace = {
      ...(mocks.localWorkspace as Record<string, unknown>),
      config: {
        dirs: [],
        defaultEditor: 'auto',
        customEditorCommand: '',
        defaultTerminal: 'auto',
        cloneProtocol: 'https',
      },
    };

    const { rerender } = renderModal();
    expect(screen.queryByText('/hydrated-workspace')).not.toBeInTheDocument();

    mocks.localWorkspace = {
      ...(mocks.localWorkspace as Record<string, unknown>),
      config: {
        dirs: ['/hydrated-workspace'],
        defaultEditor: 'cursor',
        customEditorCommand: '',
        defaultTerminal: 'default',
        cloneProtocol: 'https',
      },
    };
    rerender(
      <DialogProvider>
        <LocalWorkspaceConfigModal />
      </DialogProvider>,
    );

    expect(await screen.findByText('/hydrated-workspace')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('local-workspace-save-btn'));
    await waitFor(() => {
      expect(mocks.saveWorkspaceConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          dirs: ['/hydrated-workspace'],
          defaultEditor: 'cursor',
        }),
      );
    });
  });

  it('guards dirty Cancel/Escape and locks dismissal while saving', async () => {
    const user = userEvent.setup();
    const pendingSave = deferred<unknown>();
    mocks.saveWorkspaceConfig.mockReturnValue(pendingSave.promise);

    renderModal();

    // Change editor via design-system Select -> dirty
    const editorSelect = screen.getByLabelText(/默认编辑器|Preferred editor/i);
    await user.click(editorSelect);
    await user.click(await screen.findByRole('option', { name: /Cursor/i }));

    // Cancel triggers unsaved-changes confirm; Keep editing preserves selection
    await user.click(screen.getByRole('button', { name: /取消|Cancel/i }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(mocks.setConfigModalOpen).not.toHaveBeenCalledWith(false);

    await user.click(screen.getByRole('button', { name: /继续编辑|Keep editing/i }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());

    fireEvent.change(screen.getByTestId('local-workspace-manual-input'), {
      target: { value: '~/pending' },
    });
    expect(screen.getByRole('button', { name: /^添加$|^Add$/i })).toBeEnabled();

    // Start saving -> Cancel disabled, Close button hidden, Escape blocked
    await user.click(screen.getByTestId('local-workspace-save-btn'));
    expect(screen.getByRole('button', { name: /取消|Cancel/i })).toBeDisabled();
    expect(screen.getByTestId('local-workspace-manual-input')).toBeDisabled();
    expect(screen.getByRole('button', { name: /^添加$|^Add$/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /选择目录|Choose folder/i })).toBeDisabled();
    const removeButtons = screen.getAllByRole('button', {
      name: /移除目录|Remove folder/i,
    });
    expect(removeButtons.length).toBeGreaterThan(0);
    for (const button of removeButtons) {
      expect(button).toBeDisabled();
    }
    expect(screen.getByLabelText(/默认编辑器|Preferred editor/i)).toBeDisabled();
    expect(screen.getByLabelText(/默认终端|Preferred terminal/i)).toBeDisabled();
    expect(screen.getByTestId('local-workspace-preview-btn')).toBeDisabled();
    expect(screen.queryByRole('button', { name: /关闭|Close/i })).not.toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(mocks.setConfigModalOpen).not.toHaveBeenCalledWith(false);

    // Resolve save -> closes cleanly
    await act(async () => {
      pendingSave.resolve({ dirs: ['/workspace-a', '/workspace-b'] });
      await Promise.resolve();
    });
    expect(mocks.setConfigModalOpen).toHaveBeenCalledWith(false);
  });

  it('filters local repositories by Git status and displays batch sync progress drawer with quick actions', async () => {
    const user = userEvent.setup();
    mocks.localWorkspace = {
      ...(mocks.localWorkspace as Record<string, unknown>),
      repoPathMap: {
        'acme/behind-repo': {
          repoFullName: 'acme/behind-repo',
          path: '/workspace-a/behind-repo',
          branch: 'main',
          remoteUrl: 'https://github.com/acme/behind-repo.git',
          scannedAt: 1,
          gitStatus: {
            branch: 'main',
            upstream: 'origin/main',
            detached: false,
            dirty: false,
            ahead: 0,
            behind: 2,
            stagedCount: 0,
            modifiedCount: 0,
            untrackedCount: 0,
            checkedAt: 10,
            error: null,
          },
        },
        'acme/dirty-repo': {
          repoFullName: 'acme/dirty-repo',
          path: '/workspace-a/dirty-repo',
          branch: 'dev',
          remoteUrl: 'https://github.com/acme/dirty-repo.git',
          scannedAt: 1,
          gitStatus: {
            branch: 'dev',
            upstream: 'origin/dev',
            detached: false,
            dirty: true,
            ahead: 0,
            behind: 0,
            stagedCount: 1,
            modifiedCount: 1,
            untrackedCount: 0,
            checkedAt: 10,
            error: null,
          },
        },
      },
      batchSync: {
        running: false,
        mode: 'pull',
        total: 2,
        completed: 2,
        canceled: false,
        startedAt: 100,
        finishedAt: 200,
        results: [
          {
            repoFullName: 'acme/behind-repo',
            path: '/workspace-a/behind-repo',
            status: 'updated',
          },
          {
            repoFullName: 'acme/dirty-repo',
            path: '/workspace-a/dirty-repo',
            status: 'skipped',
            reason: 'dirty_worktree',
          },
        ],
      },
    };

    renderModal();

    expect(screen.getByTestId('local-workspace-git-section')).toBeInTheDocument();
    expect(screen.getByTestId('local-workspace-repo-row-acme/behind-repo')).toBeInTheDocument();
    expect(screen.getByTestId('local-workspace-repo-row-acme/dirty-repo')).toBeInTheDocument();

    // Filter to dirty only
    await user.click(screen.getByTestId('local-workspace-filter-dirty'));
    expect(screen.queryByTestId('local-workspace-repo-row-acme/behind-repo')).toBeNull();
    expect(screen.getByTestId('local-workspace-repo-row-acme/dirty-repo')).toBeInTheDocument();

    // Trigger batch pull
    await user.click(screen.getByTestId('local-workspace-batch-pull-btn'));
    expect(mocks.batchSyncLocalRepos).toHaveBeenCalledWith(
      [expect.objectContaining({ repoFullName: 'acme/dirty-repo' })],
      'pull',
    );

    // Batch drawer shows skipped reason and quick editor button
    const drawer = screen.getByTestId('local-workspace-batch-drawer');
    expect(drawer).toBeInTheDocument();
    expect(screen.getByTestId('batch-sync-item-acme/dirty-repo')).toHaveTextContent(
      '存在未提交改动，已跳过',
    );
    await user.click(screen.getByRole('button', { name: 'IDE 打开' }));
    expect(mocks.openInEditor).toHaveBeenCalledWith('/workspace-a/dirty-repo');

    // Batch sync drawer action buttons have focus-visible ring classes
    const dirtyItem = screen.getByTestId('batch-sync-item-acme/dirty-repo');
    const drawerActionButtons = dirtyItem.querySelectorAll('button');
    expect(drawerActionButtons).toHaveLength(2);
    for (const btn of drawerActionButtons) {
      expect(btn.className).toContain('focus-visible:ring-2');
    }
  });

  it('ignores Enter on manual root input while IME composition is active', () => {
    renderModal();
    const input = screen.getByTestId('local-workspace-manual-input');
    fireEvent.change(input, { target: { value: '/workspace-ime' } });

    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(screen.queryByText('/workspace-ime')).toBeNull();

    fireEvent.keyDown(input, { key: 'Enter', isComposing: false });
    expect(screen.getByText('/workspace-ime')).toBeInTheDocument();
  });

  it('supports roving tabIndex and Arrow/Home/End keyboard navigation on Git status filter tablist', () => {
    mocks.localWorkspace = {
      ...(mocks.localWorkspace as Record<string, unknown>),
      repoPathMap: {
        'acme/clean': {
          repoFullName: 'acme/clean',
          path: '/workspace-a/clean',
          branch: 'main',
          remoteUrl: 'https://github.com/acme/clean.git',
          scannedAt: 1,
          gitStatus: {
            branch: 'main',
            upstream: 'origin/main',
            detached: false,
            dirty: false,
            ahead: 0,
            behind: 0,
            stagedCount: 0,
            modifiedCount: 0,
            untrackedCount: 0,
            checkedAt: 10,
            error: null,
          },
        },
      },
    };

    renderModal();
    const allTab = screen.getByTestId('local-workspace-filter-all');
    const behindTab = screen.getByTestId('local-workspace-filter-behind');
    const dirtyTab = screen.getByTestId('local-workspace-filter-dirty');
    const cleanTab = screen.getByTestId('local-workspace-filter-clean');

    expect(allTab).toHaveAttribute('tabindex', '0');
    expect(behindTab).toHaveAttribute('tabindex', '-1');
    expect(allTab.className).toContain('focus-visible:ring-2');

    // ArrowRight moves selection & focus from all -> behind
    allTab.focus();
    fireEvent.keyDown(allTab, { key: 'ArrowRight' });
    expect(behindTab).toHaveAttribute('aria-selected', 'true');
    expect(behindTab).toHaveAttribute('tabindex', '0');
    expect(document.activeElement).toBe(behindTab);

    // End jumps to clean
    fireEvent.keyDown(behindTab, { key: 'End' });
    expect(cleanTab).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(cleanTab);

    // ArrowLeft moves from clean -> dirty
    fireEvent.keyDown(cleanTab, { key: 'ArrowLeft' });
    expect(dirtyTab).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(dirtyTab);

    // Home jumps back to all
    fireEvent.keyDown(dirtyTab, { key: 'Home' });
    expect(allTab).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(allTab);

    // behindTab remains inactive
    expect(behindTab).toHaveAttribute('tabindex', '-1');
  });
});

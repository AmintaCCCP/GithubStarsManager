import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DialogProvider } from '../../../hooks/useDialog';
import { LocalWorkspaceConfigModal } from './LocalWorkspaceConfigModal';
import type { LocalWorkspacePreviewScanResult } from '../hooks/useLocalWorkspacePlugin';

const mocks = vi.hoisted(() => ({
  previewScanWorkspace: vi.fn(),
  selectDirectory: vi.fn(),
  saveWorkspaceConfig: vi.fn(),
  setConfigModalOpen: vi.fn(),
  localWorkspace: null as unknown,
}));

vi.mock('../hooks/useLocalWorkspacePlugin', () => ({
  useLocalWorkspacePlugin: () => ({
    localWorkspace: mocks.localWorkspace,
    previewScanWorkspace: mocks.previewScanWorkspace,
    selectDirectory: mocks.selectDirectory,
    saveWorkspaceConfig: mocks.saveWorkspaceConfig,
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
});

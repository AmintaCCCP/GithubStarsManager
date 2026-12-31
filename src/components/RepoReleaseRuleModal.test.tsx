import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DialogProvider } from '../hooks/useDialog';
import { RepoReleaseRuleModal } from './RepoReleaseRuleModal';
import { DEFAULT_REPO_RELEASE_RULE } from '../types/releaseMonitor';
import { resetLocalAppScanCacheForTests } from '../features/releases/hooks/useLocalAppUpdater';

describe('RepoReleaseRuleModal unsaved-changes guard', () => {
  beforeEach(() => {
    resetLocalAppScanCacheForTests();
  });

  it('closes immediately via Cancel when unmodified', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <DialogProvider>
        <RepoReleaseRuleModal
          isOpen
          repoFullName="owner/repo"
          currentRule={DEFAULT_REPO_RELEASE_RULE}
          globalIncludePreRelease={false}
          sampleReleases={[]}
          onClose={onClose}
          onSave={vi.fn()}
        />
      </DialogProvider>,
    );

    await user.click(screen.getByRole('button', { name: /取消|Cancel/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('guards Cancel, Escape, and header Close button when draft is modified', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <DialogProvider>
        <RepoReleaseRuleModal
          isOpen
          repoFullName="owner/repo"
          currentRule={DEFAULT_REPO_RELEASE_RULE}
          globalIncludePreRelease={false}
          sampleReleases={[]}
          onClose={onClose}
          onSave={vi.fn()}
        />
      </DialogProvider>,
    );

    const includeInput = document.getElementById('repo-release-include-regex') as HTMLInputElement;
    fireEvent.change(includeInput, { target: { value: '^v\\d+\\.\\d+\\.\\d+$' } });

    // Cancel -> Keep editing preserves draft
    await user.click(screen.getByRole('button', { name: /取消|Cancel/i }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: /继续编辑|Keep editing/i }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(includeInput).toHaveValue('^v\\d+\\.\\d+\\.\\d+$');

    // Escape -> Keep editing
    await user.keyboard('{Escape}');
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /继续编辑|Keep editing/i }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());

    // Header Close -> Discard changes closes modal
    await user.click(screen.getByRole('button', { name: /关闭|Close/i }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /放弃更改|Discard changes/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('displays suggested local app matches in desktop mode and binds on one-click confirmation', async () => {
    const originalElectronAPI = window.electronAPI;
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: {
        isElectron: true,
        localApps: {
          scan: vi.fn(async () => ({ ok: true, apps: [] })),
          probeVersion: vi.fn(),
          selectPath: vi.fn(),
          applyUpdate: vi.fn(),
          rollback: vi.fn(),
          listBackups: vi.fn(),
          runHook: vi.fn(),
        },
      },
    });

    try {
      const user = userEvent.setup();
      const onSave = vi.fn();
      const onClose = vi.fn();

      render(
        <DialogProvider>
          <RepoReleaseRuleModal
            isOpen
            repoFullName="obsidianmd/obsidian-releases"
            currentRule={DEFAULT_REPO_RELEASE_RULE}
            globalIncludePreRelease={false}
            sampleReleases={[]}
            suggestedApps={[
              {
                repoFullName: 'obsidianmd/obsidian-releases',
                repoKey: 'obsidianmd/obsidian-releases',
                app: {
                  type: 'macos_app',
                  display_name: 'Obsidian',
                  bundle_id: 'md.obsidian',
                  install_path: '/Applications/Obsidian.app',
                  version: '1.7.0',
                },
                confidence: 'low',
                reason: 'partial_name',
                score: 40,
              },
            ]}
            onClose={onClose}
            onSave={onSave}
          />
        </DialogProvider>,
      );

      expect(screen.getByTestId('repo-rule-suggested-apps')).toBeInTheDocument();
      await user.click(screen.getByTestId('repo-rule-confirm-suggested-app'));

      const installedInput = document.getElementById(
        'repo-release-installed-version',
      ) as HTMLInputElement;
      expect(installedInput).toHaveValue('1.7.0');

      await user.click(screen.getByRole('button', { name: /保存配置|Save Settings/i }));
      expect(onSave).toHaveBeenCalledWith(
        'obsidianmd/obsidian-releases',
        expect.objectContaining({
          installed_version: '1.7.0',
          local_target: expect.objectContaining({
            display_name: 'Obsidian',
            bundle_id: 'md.obsidian',
          }),
        }),
      );
    } finally {
      Object.defineProperty(window, 'electronAPI', {
        configurable: true,
        writable: true,
        value: originalElectronAPI,
      });
    }
  });

  it('does not render low-confidence or conflict badge for high-confidence suggested apps', () => {
    const originalElectronAPI = window.electronAPI;
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: {
        isElectron: true,
        localApps: {
          scan: vi.fn(async () => ({ ok: true, apps: [] })),
          probeVersion: vi.fn(),
          selectPath: vi.fn(),
          applyUpdate: vi.fn(),
          rollback: vi.fn(),
          listBackups: vi.fn(),
          runHook: vi.fn(),
        },
      },
    });

    const targetRepo = 'sindresorhus/caprine';

    try {
      render(
        <DialogProvider>
          <RepoReleaseRuleModal
            isOpen
            repoFullName={targetRepo}
            currentRule={DEFAULT_REPO_RELEASE_RULE}
            globalIncludePreRelease={false}
            sampleReleases={[]}
            suggestedApps={[
              {
                repoFullName: targetRepo,
                repoKey: targetRepo,
                app: {
                  type: 'macos_app',
                  display_name: 'Caprine',
                  bundle_id: 'com.sindresorhus.caprine',
                  install_path: '/Applications/Caprine.app',
                  version: '2.59.0',
                },
                confidence: 'high',
                reason: 'bundle_owner_repo',
                score: 100,
              },
            ]}
            onClose={vi.fn()}
            onSave={vi.fn()}
          />
        </DialogProvider>,
      );

      const container = screen.getByTestId('repo-rule-suggested-apps');
      expect(container).toBeInTheDocument();
      expect(container).toHaveTextContent('Caprine');
      expect(container).not.toHaveTextContent(/候选匹配|Candidate|多个候选|Multiple matches/i);
    } finally {
      Object.defineProperty(window, 'electronAPI', {
        configurable: true,
        writable: true,
        value: originalElectronAPI,
      });
    }
  });

  it('does not show suggested apps or overwrite a manually set installed version', async () => {
    const originalElectronAPI = window.electronAPI;
    const scanMock = vi.fn(async () => ({
      ok: true,
      apps: [
        {
          type: 'macos_app' as const,
          display_name: 'Caprine',
          bundle_id: 'com.sindresorhus.caprine',
          install_path: '/Applications/Caprine.app',
          version: '2.59.0',
        },
      ],
    }));
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: {
        isElectron: true,
        localApps: {
          scan: scanMock,
          probeVersion: vi.fn(),
          selectPath: vi.fn(),
          applyUpdate: vi.fn(),
          rollback: vi.fn(),
          listBackups: vi.fn(),
          runHook: vi.fn(),
        },
      },
    });

    try {
      const user = userEvent.setup();
      render(
        <DialogProvider>
          <RepoReleaseRuleModal
            isOpen
            repoFullName="sindresorhus/caprine"
            currentRule={{ ...DEFAULT_REPO_RELEASE_RULE, installed_version: '1.0.0' }}
            globalIncludePreRelease={false}
            sampleReleases={[]}
            onClose={vi.fn()}
            onSave={vi.fn()}
          />
        </DialogProvider>,
      );

      expect(screen.queryByTestId('repo-rule-suggested-apps')).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /绑定本机应用|Bind Local App/i }));
      await waitFor(() => expect(scanMock).toHaveBeenCalledTimes(1));
      expect(screen.queryByTestId('repo-rule-suggested-apps')).not.toBeInTheDocument();
      expect(document.getElementById('repo-release-installed-version')).toHaveValue('1.0.0');
    } finally {
      Object.defineProperty(window, 'electronAPI', {
        configurable: true,
        writable: true,
        value: originalElectronAPI,
      });
    }
  });
});

import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BackupPanel } from './BackupPanel';
import { useAppStore } from '../../store/useAppStore';
import { createDefaultGistSyncConfig } from '../../store/schema';
import { makeT } from '../../i18n/useT';
import {
  buildGistSyncBundle,
  summarizeGistSyncBundle,
} from '../../features/settings/application/gistSyncSchema';
import type { RemoteGistSyncInspection } from '../../features/settings/application/gistSyncService';

vi.mock('../../store/useAppStore', async (importOriginal) => importOriginal());

const mocks = vi.hoisted(() => ({
  useBackupActions: vi.fn(),
  useGistSyncActions: vi.fn(),
  createAndBind: vi.fn(),
  bindManifest: vi.fn(),
  unbind: vi.fn(),
  push: vi.fn(),
  preparePull: vi.fn(),
  cancelPull: vi.fn(),
  confirmRestore: vi.fn(),
  cancelConflict: vi.fn(),
  resolveConflictMergeAndPush: vi.fn(),
  resolveConflictPullRestore: vi.fn(),
  resolveConflictForceOverwrite: vi.fn(),
  setPassphrase: vi.fn(),
  setEncryptionEnabled: vi.fn(),
  clearError: vi.fn(),
}));

vi.mock('../../features/settings/hooks/useBackupActions', () => ({
  useBackupActions: mocks.useBackupActions,
}));

vi.mock('../../features/settings/hooks/useGistSyncActions', () => ({
  useGistSyncActions: mocks.useGistSyncActions,
}));

describe('BackupPanel Secret Gist Cloud Sync', () => {
  const t = makeT('zh', 'app');

  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.setState({
      language: 'zh',
      lastBackup: null,
      includeKeysInBackup: false,
    });
    mocks.useBackupActions.mockReturnValue({
      activeConfig: undefined,
      isBackingUp: false,
      isLoadingSnapshots: false,
      isRestoring: false,
      backup: vi.fn(),
      listSnapshots: vi.fn(),
      inspectSnapshot: vi.fn(),
      restoreSnapshot: vi.fn(),
    });
  });

  it('shows auth guidance and disables sync actions when signed out, while showing data scope', () => {
    mocks.useGistSyncActions.mockReturnValue({
      isAuthenticated: false,
      ownerLogin: null,
      config: createDefaultGistSyncConfig(),
      isBound: false,
      isOwnerMismatch: false,
      localStats: {
        customCategoryCount: 3,
        releaseSubscriptionCount: 5,
        annotatedRepoCount: 12,
        aiAnalyzedRepoCount: 8,
      },
      passphrase: '',
      setPassphrase: mocks.setPassphrase,
      setEncryptionEnabled: mocks.setEncryptionEnabled,
      isCreating: false,
      isBinding: false,
      isPushing: false,
      isPulling: false,
      isRestoring: false,
      isBusy: false,
      lastError: null,
      clearError: mocks.clearError,
      pendingInspection: null,
      createAndBind: mocks.createAndBind,
      bindManifest: mocks.bindManifest,
      unbind: mocks.unbind,
      push: mocks.push,
      preparePull: mocks.preparePull,
      cancelPull: mocks.cancelPull,
      confirmRestore: mocks.confirmRestore,
    });

    render(<BackupPanel t={t} />);

    expect(screen.getByText('GitHub Secret Gist 云端同步')).toBeInTheDocument();
    expect(screen.getByText('请先登录 GitHub 账号并授予 gist 权限')).toBeInTheDocument();
    expect(screen.getByText('需要具备 gist 权限的 GitHub Token')).toBeInTheDocument();
    expect(screen.getByText(/早期创建的旧 Token 可能缺少 gist 权限/)).toBeInTheDocument();
    const tokenLink = screen.getByRole('link', { name: '更新或创建经典 Token' });
    expect(tokenLink).toHaveAttribute(
      'href',
      expect.stringContaining('scopes=public_repo,gist,user,notifications'),
    );
    expect(tokenLink).toHaveAttribute('target', '_blank');
    expect(tokenLink).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByRole('button', { name: '一键创建并绑定' })).toBeDisabled();
    expect(screen.getByText('同步包含（仅不可再生数据）')).toBeInTheDocument();
    expect(screen.getByText('不包含（可从 GitHub 重新拉取）')).toBeInTheDocument();
    expect(screen.getByText(/Release 更新日志正文与附件资产列表/)).toBeInTheDocument();
  });

  it('renders bound pull-first protection state, module status grid, and restore confirmation dialog', () => {
    const config = createDefaultGistSyncConfig();
    config.manifestGistId = '8f3a9c2e99884b1d';
    config.ownerLogin = 'AmintaCCCP';
    config.requiresInitialPull = true;

    const bundle = buildGistSyncBundle(useAppStore.getState(), '2026-12-29T10:00:00Z');
    const pendingInspection: RemoteGistSyncInspection = {
      manifest: {
        schemaVersion: '1.0',
        app: 'github-stars-manager',
        ownerLogin: 'AmintaCCCP',
        updatedAt: '2026-12-29T10:00:00Z',
        modules: {
          settings: {
            gistId: 'g1',
            hash: 'h1',
            updatedAt: '2026-12-29T10:00:00Z',
            encoding: 'plain',
            compressed: false,
            encrypted: false,
            files: ['gsm-sync.settings.json'],
            itemCount: 1,
            byteLength: 100,
          },
          annotations: {
            gistId: 'g2',
            hash: 'h2',
            updatedAt: '2026-12-29T10:00:00Z',
            encoding: 'plain',
            compressed: false,
            encrypted: false,
            files: ['gsm-sync.annotations.json'],
            itemCount: 2,
            byteLength: 100,
          },
          aiAnalysis: {
            gistId: 'g3',
            hash: 'h3',
            updatedAt: '2026-12-29T10:00:00Z',
            encoding: 'gzip',
            compressed: true,
            encrypted: false,
            files: ['gsm-sync.ai-analysis.gz.b64.json'],
            itemCount: 3,
            byteLength: 100,
          },
        },
      },
      manifestUpdatedAt: '2026-12-29T10:00:00Z',
      bundle,
      summary: summarizeGistSyncBundle(bundle),
      nextConfig: { ...config, requiresInitialPull: false },
    };

    mocks.useGistSyncActions.mockReturnValue({
      isAuthenticated: true,
      ownerLogin: 'AmintaCCCP',
      config,
      isBound: true,
      isOwnerMismatch: false,
      localStats: {
        customCategoryCount: 2,
        releaseSubscriptionCount: 4,
        annotatedRepoCount: 10,
        aiAnalyzedRepoCount: 6,
      },
      passphrase: '',
      setPassphrase: mocks.setPassphrase,
      setEncryptionEnabled: mocks.setEncryptionEnabled,
      isCreating: false,
      isBinding: false,
      isPushing: false,
      isPulling: false,
      isRestoring: false,
      isBusy: false,
      lastError: null,
      clearError: mocks.clearError,
      pendingInspection,
      pendingRestoreDiff: {
        localCustomCategoryCount: 2,
        remoteCustomCategoryCount: 1,
        localOnlyCustomCategoryCount: 1,
        localReleaseSubscriptionCount: 4,
        remoteReleaseSubscriptionCount: 2,
        localOnlyReleaseSubscriptionCount: 2,
        localAnnotatedRepoCount: 10,
        remoteAnnotatedRepoCount: 2,
        localOnlyAnnotatedRepoCount: 8,
        localAiAnalyzedRepoCount: 6,
        remoteAiAnalyzedRepoCount: 3,
        localOnlyAiAnalyzedRepoCount: 3,
      },
      pendingConflict: null,
      remoteHasEncryptedModules: false,
      decryptionRequested: false,
      isResolvingConflict: false,
      createAndBind: mocks.createAndBind,
      bindManifest: mocks.bindManifest,
      unbind: mocks.unbind,
      push: mocks.push,
      preparePull: mocks.preparePull,
      cancelPull: mocks.cancelPull,
      confirmRestore: mocks.confirmRestore,
      cancelConflict: mocks.cancelConflict,
      resolveConflictMergeAndPush: mocks.resolveConflictMergeAndPush,
      resolveConflictPullRestore: mocks.resolveConflictPullRestore,
      resolveConflictForceOverwrite: mocks.resolveConflictForceOverwrite,
    });

    render(<BackupPanel t={t} />);

    expect(screen.getByText(/新设备首次绑定后，请先执行一次云端拉取恢复/)).toBeInTheDocument();
    expect(screen.getByText('8f3a9c2e...4b1d')).toBeInTheDocument();
    expect(screen.getByText('01 · 核心配置与订阅')).toBeInTheDocument();
    expect(screen.getByText('02 · 分类与个人标注')).toBeInTheDocument();
    expect(screen.getByText('03 · AI 分析结果')).toBeInTheDocument();

    const pushButton = screen.getByRole('button', { name: '推送到云端（需先拉取）', hidden: true });
    expect(pushButton).toBeDisabled();

    // Restore confirmation dialog is open with merge selected by default
    expect(screen.getByText('确认从 Secret Gist 拉取恢复')).toBeInTheDocument();
    expect(screen.getByText('以下可再生缓存不会被覆盖，恢复后可按需重新拉取')).toBeInTheDocument();
    expect(screen.queryByTestId('gist-restore-replace-warning')).toBeNull();

    // Clicking replace shows high-risk warning for local-only data including custom categories
    fireEvent.click(screen.getByTestId('gist-restore-mode-replace'));
    const replaceWarning = screen.getByTestId('gist-restore-replace-warning');
    expect(replaceWarning).toBeInTheDocument();
    expect(replaceWarning.textContent).toContain('8 条备注');
    expect(replaceWarning.textContent).toContain('3 条 AI 分析');
    expect(replaceWarning.textContent).toContain('1 个自定义分类');
    expect(replaceWarning.textContent).toContain('Release 订阅: 2');

    // Switch back to merge and confirm
    fireEvent.click(screen.getByTestId('gist-restore-mode-merge'));
    fireEvent.click(screen.getByRole('button', { name: '确认合并恢复' }));
    expect(mocks.confirmRestore).toHaveBeenCalledWith({ keepCurrentWebDAV: true, mode: 'merge' });
  });

  it('renders conflict resolution dialog with merge-and-push, pull-restore, and force-overwrite actions', () => {
    const config = createDefaultGistSyncConfig();
    config.manifestGistId = '8f3a9c2e99884b1d';
    config.ownerLogin = 'AmintaCCCP';
    config.requiresInitialPull = false;

    const hookState = {
      isAuthenticated: true,
      ownerLogin: 'AmintaCCCP',
      config,
      isBound: true,
      isOwnerMismatch: false,
      localStats: {
        customCategoryCount: 2,
        releaseSubscriptionCount: 4,
        annotatedRepoCount: 10,
        aiAnalyzedRepoCount: 6,
      },
      passphrase: '',
      setPassphrase: mocks.setPassphrase,
      setEncryptionEnabled: mocks.setEncryptionEnabled,
      isCreating: false,
      isBinding: false,
      isPushing: false,
      isPulling: false,
      isRestoring: false,
      isResolvingConflict: false,
      isBusy: false,
      lastError: null,
      clearError: mocks.clearError,
      pendingInspection: null,
      pendingRestoreDiff: null,
      pendingConflict: {
        remoteUpdatedAt: '2026-12-30T10:00:00Z',
        localUpdatedAt: '2026-12-29T10:00:00Z',
        remoteEncrypted: false,
        inspection: null,
        remoteSummary: {
          customCategoryCount: 1,
          releaseSubscriptionCount: 2,
          annotatedRepoCount: 4,
          aiAnalyzedRepoCount: 2,
        },
        diff: {
          localCustomCategoryCount: 2,
          remoteCustomCategoryCount: 1,
          localOnlyCustomCategoryCount: 1,
          localReleaseSubscriptionCount: 4,
          remoteReleaseSubscriptionCount: 2,
          localOnlyReleaseSubscriptionCount: 2,
          localAnnotatedRepoCount: 10,
          remoteAnnotatedRepoCount: 4,
          localOnlyAnnotatedRepoCount: 6,
          localAiAnalyzedRepoCount: 6,
          remoteAiAnalyzedRepoCount: 2,
          localOnlyAiAnalyzedRepoCount: 4,
        },
      },
      remoteHasEncryptedModules: false,
      decryptionRequested: false,
      createAndBind: mocks.createAndBind,
      bindManifest: mocks.bindManifest,
      unbind: mocks.unbind,
      push: mocks.push,
      preparePull: mocks.preparePull,
      cancelPull: mocks.cancelPull,
      confirmRestore: mocks.confirmRestore,
      cancelConflict: mocks.cancelConflict,
      resolveConflictMergeAndPush: mocks.resolveConflictMergeAndPush,
      resolveConflictPullRestore: mocks.resolveConflictPullRestore,
      resolveConflictForceOverwrite: mocks.resolveConflictForceOverwrite,
    };
    mocks.useGistSyncActions.mockReturnValue(hookState);

    const { rerender } = render(<BackupPanel t={t} />);

    expect(screen.getByTestId('gist-conflict-dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '确认合并并推送' }));
    expect(mocks.resolveConflictMergeAndPush).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByDisplayValue('pull-restore'));
    hookState.passphrase = 'updated-passphrase';
    rerender(<BackupPanel t={t} />);
    expect(screen.getByDisplayValue('pull-restore')).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: '查看云端恢复预览' }));
    expect(mocks.resolveConflictPullRestore).toHaveBeenCalledWith('updated-passphrase');

    fireEvent.click(screen.getByRole('button', { name: '强制以本地覆盖云端' }));
    expect(mocks.resolveConflictForceOverwrite).toHaveBeenCalledTimes(1);
  });

  it('locks conflict dialog controls and shows spinner exclusively on force-overwrite button when force-overwrite is in flight', () => {
    const config = createDefaultGistSyncConfig();
    config.manifestGistId = '8f3a9c2e99884b1d';
    config.ownerLogin = 'AmintaCCCP';
    config.encryptionEnabled = true;

    mocks.useGistSyncActions.mockReturnValue({
      isAuthenticated: true,
      ownerLogin: 'AmintaCCCP',
      config,
      isBound: true,
      isOwnerMismatch: false,
      localStats: {
        customCategoryCount: 2,
        releaseSubscriptionCount: 4,
        annotatedRepoCount: 10,
        aiAnalyzedRepoCount: 6,
      },
      passphrase: 'secret',
      setPassphrase: mocks.setPassphrase,
      setEncryptionEnabled: mocks.setEncryptionEnabled,
      isCreating: false,
      isBinding: false,
      isPushing: false,
      isPulling: false,
      isRestoring: false,
      conflictActionInFlight: 'force-overwrite',
      isResolvingConflict: true,
      isBusy: true,
      lastError: null,
      clearError: mocks.clearError,
      pendingInspection: null,
      pendingRestoreDiff: null,
      pendingConflict: {
        remoteUpdatedAt: '2026-12-30T10:00:00Z',
        localUpdatedAt: '2026-12-29T10:00:00Z',
        remoteEncrypted: false,
        inspection: null,
        remoteSummary: {
          customCategoryCount: 1,
          releaseSubscriptionCount: 2,
          annotatedRepoCount: 4,
          aiAnalyzedRepoCount: 2,
        },
        diff: null,
      },
      remoteHasEncryptedModules: false,
      decryptionRequested: false,
      createAndBind: mocks.createAndBind,
      bindManifest: mocks.bindManifest,
      unbind: mocks.unbind,
      push: mocks.push,
      preparePull: mocks.preparePull,
      cancelPull: mocks.cancelPull,
      confirmRestore: mocks.confirmRestore,
      cancelConflict: mocks.cancelConflict,
      resolveConflictMergeAndPush: mocks.resolveConflictMergeAndPush,
      resolveConflictPullRestore: mocks.resolveConflictPullRestore,
      resolveConflictForceOverwrite: mocks.resolveConflictForceOverwrite,
    });

    render(<BackupPanel t={t} />);

    const dialog = screen.getByTestId('gist-conflict-dialog');
    expect(dialog.className).toContain('max-h-[85vh]');
    expect(dialog.className).toContain('overflow-hidden');
    expect(dialog.className).toContain('flex-col');

    // Top-right close button is hidden while locked
    expect(within(dialog).queryByRole('button', { name: '关闭' })).toBeNull();

    // Both radio buttons and passphrase input are disabled
    expect(screen.getByDisplayValue('merge-push')).toBeDisabled();
    expect(screen.getByDisplayValue('pull-restore')).toBeDisabled();
    expect(within(dialog).getByLabelText('输入加密口令')).toBeDisabled();

    // All three buttons are disabled
    const forceBtn = screen.getByRole('button', { name: '强制以本地覆盖云端' });
    const cancelBtn = screen.getByRole('button', { name: '取消' });
    const confirmBtn = screen.getByRole('button', { name: '确认合并并推送' });
    expect(forceBtn).toBeDisabled();
    expect(cancelBtn).toBeDisabled();
    expect(confirmBtn).toBeDisabled();

    // Only force-overwrite button shows aria-busy and spinning loader
    expect(forceBtn).toHaveAttribute('aria-busy', 'true');
    expect(forceBtn.querySelector('.animate-spin')).not.toBeNull();
    expect(confirmBtn).toHaveAttribute('aria-busy', 'false');
    expect(confirmBtn.querySelector('.animate-spin')).toBeNull();
  });

  it('locks conflict dialog and shows spinner on primary button when pull-restore is in flight', () => {
    const config = createDefaultGistSyncConfig();
    config.manifestGistId = '8f3a9c2e99884b1d';
    config.ownerLogin = 'AmintaCCCP';

    mocks.useGistSyncActions.mockReturnValue({
      isAuthenticated: true,
      ownerLogin: 'AmintaCCCP',
      config,
      isBound: true,
      isOwnerMismatch: false,
      localStats: {
        customCategoryCount: 2,
        releaseSubscriptionCount: 4,
        annotatedRepoCount: 10,
        aiAnalyzedRepoCount: 6,
      },
      passphrase: '',
      setPassphrase: mocks.setPassphrase,
      setEncryptionEnabled: mocks.setEncryptionEnabled,
      isCreating: false,
      isBinding: false,
      isPushing: false,
      isPulling: true,
      isRestoring: false,
      conflictActionInFlight: 'pull',
      isResolvingConflict: true,
      isBusy: true,
      lastError: null,
      clearError: mocks.clearError,
      pendingInspection: null,
      pendingRestoreDiff: null,
      pendingConflict: {
        remoteUpdatedAt: '2026-12-30T10:00:00Z',
        localUpdatedAt: '2026-12-29T10:00:00Z',
        remoteEncrypted: false,
        inspection: null,
        remoteSummary: {
          customCategoryCount: 1,
          releaseSubscriptionCount: 2,
          annotatedRepoCount: 4,
          aiAnalyzedRepoCount: 2,
        },
        diff: null,
      },
      remoteHasEncryptedModules: false,
      decryptionRequested: false,
      createAndBind: mocks.createAndBind,
      bindManifest: mocks.bindManifest,
      unbind: mocks.unbind,
      push: mocks.push,
      preparePull: mocks.preparePull,
      cancelPull: mocks.cancelPull,
      confirmRestore: mocks.confirmRestore,
      cancelConflict: mocks.cancelConflict,
      resolveConflictMergeAndPush: mocks.resolveConflictMergeAndPush,
      resolveConflictPullRestore: mocks.resolveConflictPullRestore,
      resolveConflictForceOverwrite: mocks.resolveConflictForceOverwrite,
    });

    render(<BackupPanel t={t} />);

    const dialog = screen.getByTestId('gist-conflict-dialog');
    expect(within(dialog).queryByRole('button', { name: '关闭' })).toBeNull();

    const forceBtn = screen.getByRole('button', { name: '强制以本地覆盖云端' });
    const confirmBtn = screen.getByRole('button', { name: '确认合并并推送' });
    expect(forceBtn).toBeDisabled();
    expect(forceBtn).toHaveAttribute('aria-busy', 'false');
    expect(forceBtn.querySelector('.animate-spin')).toBeNull();
    expect(confirmBtn).toBeDisabled();
    expect(confirmBtn).toHaveAttribute('aria-busy', 'true');
    expect(confirmBtn.querySelector('.animate-spin')).not.toBeNull();
  });

  it('renders inline error notice inside conflict dialog and shows local encryption passphrase hint when only local encryption is enabled', () => {
    const config = createDefaultGistSyncConfig();
    config.manifestGistId = '8f3a9c2e99884b1d';
    config.ownerLogin = 'AmintaCCCP';
    config.encryptionEnabled = true;

    mocks.useGistSyncActions.mockReturnValue({
      isAuthenticated: true,
      ownerLogin: 'AmintaCCCP',
      config,
      isBound: true,
      isOwnerMismatch: false,
      localStats: {
        customCategoryCount: 2,
        releaseSubscriptionCount: 4,
        annotatedRepoCount: 10,
        aiAnalyzedRepoCount: 6,
      },
      passphrase: '',
      setPassphrase: mocks.setPassphrase,
      setEncryptionEnabled: mocks.setEncryptionEnabled,
      isCreating: false,
      isBinding: false,
      isPushing: false,
      isPulling: false,
      isRestoring: false,
      conflictActionInFlight: null,
      isResolvingConflict: false,
      isBusy: false,
      lastError: '已开启同步口令加密，请先输入加密口令后再推送。',
      clearError: mocks.clearError,
      pendingInspection: null,
      pendingRestoreDiff: null,
      pendingConflict: {
        remoteUpdatedAt: '2026-12-30T10:00:00Z',
        localUpdatedAt: '2026-12-29T10:00:00Z',
        remoteEncrypted: false,
        inspection: null,
        remoteSummary: {
          customCategoryCount: 1,
          releaseSubscriptionCount: 2,
          annotatedRepoCount: 4,
          aiAnalyzedRepoCount: 2,
        },
        diff: null,
      },
      remoteHasEncryptedModules: false,
      decryptionRequested: false,
      createAndBind: mocks.createAndBind,
      bindManifest: mocks.bindManifest,
      unbind: mocks.unbind,
      push: mocks.push,
      preparePull: mocks.preparePull,
      cancelPull: mocks.cancelPull,
      confirmRestore: mocks.confirmRestore,
      cancelConflict: mocks.cancelConflict,
      resolveConflictMergeAndPush: mocks.resolveConflictMergeAndPush,
      resolveConflictPullRestore: mocks.resolveConflictPullRestore,
      resolveConflictForceOverwrite: mocks.resolveConflictForceOverwrite,
    });

    render(<BackupPanel t={t} />);

    // Top-right close button is visible when unlocked
    const dialog = screen.getByTestId('gist-conflict-dialog');
    expect(within(dialog).getByRole('button', { name: '关闭' })).toBeEnabled();

    // Local encryption hint & passphrase input are rendered for merge-push even though remoteEncrypted is false
    expect(
      within(dialog).getByText('本地已启用同步加密，推送或强制覆盖前请输入加密口令：'),
    ).toBeInTheDocument();
    const passInput = within(dialog).getByLabelText('输入加密口令');
    expect(passInput).toBeEnabled();
    fireEvent.change(passInput, { target: { value: 'new-pass' } });
    expect(mocks.setPassphrase).toHaveBeenCalledWith('new-pass');

    // Inline error notice is rendered inside the conflict dialog with role="alert"
    const inlineError = screen.getByTestId('gist-conflict-error-notice');
    expect(inlineError).toHaveAttribute('role', 'alert');
    expect(inlineError).toHaveTextContent('已开启同步口令加密，请先输入加密口令后再推送。');
  });

  it('keeps passphrase input visible with adapted hint when only local encryption is enabled under pull-restore and allows force-overwrite after entering passphrase', () => {
    const config = createDefaultGistSyncConfig();
    config.manifestGistId = '8f3a9c2e99884b1d';
    config.ownerLogin = 'AmintaCCCP';
    config.encryptionEnabled = true;

    const hookState = {
      isAuthenticated: true,
      ownerLogin: 'AmintaCCCP',
      config,
      isBound: true,
      isOwnerMismatch: false,
      localStats: {
        customCategoryCount: 2,
        releaseSubscriptionCount: 4,
        annotatedRepoCount: 10,
        aiAnalyzedRepoCount: 6,
      },
      passphrase: '',
      setPassphrase: vi.fn((next: string) => {
        hookState.passphrase = next;
      }),
      setEncryptionEnabled: mocks.setEncryptionEnabled,
      isCreating: false,
      isBinding: false,
      isPushing: false,
      isPulling: false,
      isRestoring: false,
      conflictActionInFlight: null as 'merge' | 'pull' | 'force-overwrite' | null,
      isResolvingConflict: false,
      isBusy: false,
      lastError: null as string | null,
      clearError: mocks.clearError,
      pendingInspection: null,
      pendingRestoreDiff: null,
      pendingConflict: {
        remoteUpdatedAt: '2026-12-30T10:00:00Z',
        localUpdatedAt: '2026-12-29T10:00:00Z',
        remoteEncrypted: false,
        inspection: null,
        remoteSummary: {
          customCategoryCount: 1,
          releaseSubscriptionCount: 2,
          annotatedRepoCount: 4,
          aiAnalyzedRepoCount: 2,
        },
        diff: null,
      },
      remoteHasEncryptedModules: false,
      decryptionRequested: false,
      createAndBind: mocks.createAndBind,
      bindManifest: mocks.bindManifest,
      unbind: mocks.unbind,
      push: mocks.push,
      preparePull: mocks.preparePull,
      cancelPull: mocks.cancelPull,
      confirmRestore: mocks.confirmRestore,
      cancelConflict: mocks.cancelConflict,
      resolveConflictMergeAndPush: mocks.resolveConflictMergeAndPush,
      resolveConflictPullRestore: mocks.resolveConflictPullRestore,
      resolveConflictForceOverwrite: vi.fn(async () => {
        if (!hookState.passphrase.trim()) {
          hookState.lastError = '已开启同步口令加密，请先输入加密口令后再推送。';
          return false;
        }
        hookState.lastError = null;
        return true;
      }),
    };
    mocks.useGistSyncActions.mockReturnValue(hookState);

    const { rerender } = render(<BackupPanel t={t} />);
    const dialog = screen.getByTestId('gist-conflict-dialog');

    // merge-push (default): local encryption hint & passphrase input are shown
    expect(
      within(dialog).getByText('本地已启用同步加密，推送或强制覆盖前请输入加密口令：'),
    ).toBeInTheDocument();
    expect(within(dialog).getByLabelText('输入加密口令')).toBeEnabled();

    // Switch to pull-restore with remoteEncrypted=false: passphrase input stays visible with adapted hint
    fireEvent.click(within(dialog).getByDisplayValue('pull-restore'));
    expect(
      within(dialog).getByText(
        '拉取恢复未加密的远端备份无需口令；若要“强制以本地覆盖云端”，请先输入本地加密口令：',
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getByLabelText('输入加密口令')).toBeEnabled();

    // Clicking force-overwrite directly while pull-restore is selected and passphrase is empty shows inline error
    const forceBtn = within(dialog).getByRole('button', { name: '强制以本地覆盖云端' });
    fireEvent.click(forceBtn);
    expect(hookState.resolveConflictForceOverwrite).toHaveBeenCalledTimes(1);
    rerender(<BackupPanel t={t} />);
    expect(screen.getByTestId('gist-conflict-error-notice')).toHaveTextContent(
      '已开启同步口令加密，请先输入加密口令后再推送。',
    );

    // Without switching back to merge-push, user enters passphrase and completes force-overwrite
    const passInput = within(dialog).getByLabelText('输入加密口令');
    expect(passInput).toBeEnabled();
    fireEvent.change(passInput, { target: { value: 'local-secret' } });
    expect(hookState.setPassphrase).toHaveBeenCalledWith('local-secret');
    rerender(<BackupPanel t={t} />);

    fireEvent.click(forceBtn);
    expect(hookState.resolveConflictForceOverwrite).toHaveBeenCalledTimes(2);
    expect(hookState.lastError).toBeNull();
    expect(within(dialog).getByDisplayValue('pull-restore')).toBeChecked();

    // When force-overwrite is in flight under pull-restore: shows write hint and disables input
    hookState.conflictActionInFlight = 'force-overwrite';
    hookState.isResolvingConflict = true;
    rerender(<BackupPanel t={t} />);
    expect(
      within(dialog).getByText('本地已启用同步加密，推送或强制覆盖前请输入加密口令：'),
    ).toBeInTheDocument();
    expect(within(dialog).getByLabelText('输入加密口令')).toBeDisabled();

    // When remoteEncrypted is true (even with local encryption off): decryption passphrase input is always shown
    hookState.conflictActionInFlight = null;
    hookState.isResolvingConflict = false;
    hookState.config = { ...config, encryptionEnabled: false };
    hookState.pendingConflict = { ...hookState.pendingConflict, remoteEncrypted: true };
    rerender(<BackupPanel t={t} />);
    expect(within(dialog).getByLabelText('输入解密口令以读取远端加密备份')).toBeEnabled();

    // When neither remote nor local encryption is enabled: passphrase input is hidden
    hookState.pendingConflict = { ...hookState.pendingConflict, remoteEncrypted: false };
    rerender(<BackupPanel t={t} />);
    expect(within(dialog).queryByLabelText('输入加密口令')).toBeNull();
    expect(within(dialog).queryByLabelText('输入解密口令以读取远端加密备份')).toBeNull();
  });
});

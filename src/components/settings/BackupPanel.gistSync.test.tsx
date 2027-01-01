import { fireEvent, render, screen } from '@testing-library/react';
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
    expect(screen.getByRole('link', { name: '更新或创建 Token' })).toHaveAttribute(
      'href',
      expect.stringContaining('scopes=public_repo,gist,user,notifications'),
    );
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
      createAndBind: mocks.createAndBind,
      bindManifest: mocks.bindManifest,
      unbind: mocks.unbind,
      push: mocks.push,
      preparePull: mocks.preparePull,
      cancelPull: mocks.cancelPull,
      confirmRestore: mocks.confirmRestore,
    });

    render(<BackupPanel t={t} />);

    expect(screen.getByText(/新设备首次绑定后，请先执行一次云端拉取恢复/)).toBeInTheDocument();
    expect(screen.getByText('8f3a9c2e...4b1d')).toBeInTheDocument();
    expect(screen.getByText('01 · 核心配置与订阅')).toBeInTheDocument();
    expect(screen.getByText('02 · 分类与个人标注')).toBeInTheDocument();
    expect(screen.getByText('03 · AI 分析结果')).toBeInTheDocument();

    const pushButton = screen.getByRole('button', { name: '推送到云端（需先拉取）', hidden: true });
    expect(pushButton).toBeDisabled();

    // Restore confirmation dialog is open
    expect(screen.getByText('确认从 Secret Gist 拉取恢复')).toBeInTheDocument();
    expect(screen.getByText('以下可再生缓存不会被覆盖，恢复后可按需重新拉取')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '确认恢复并解锁推送' }));
    expect(mocks.confirmRestore).toHaveBeenCalledWith({ keepCurrentWebDAV: true });
  });
});

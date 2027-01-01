import { useCallback, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useT } from '../../../i18n/useT';
import { useAppStore } from '../../../store/useAppStore';
import { createDefaultGistSyncConfig } from '../../../store/schema';
import { useOptionalDialog } from '../../../hooks/useDialog';
import { useUserFacingError } from '../../../utils/userFacingError';
import { createGitHubApiService } from '../../../services/githubApiFactory';
import type { GistSyncConfig } from '../../../types';
import {
  buildGistSyncRestorePatch,
  extractAiAnalysisModulePayload,
  extractAnnotationsModulePayload,
  type GistSyncRestoreOptions,
} from '../application/gistSyncSchema';
import {
  bindExistingManifestGist,
  bootstrapGistSync,
  classifyGistApiError,
  inspectRemoteGistSync,
  pushGistSync,
  type GistSyncError,
  type RemoteGistSyncInspection,
} from '../application/gistSyncService';

export interface GistSyncLocalStats {
  customCategoryCount: number;
  releaseSubscriptionCount: number;
  annotatedRepoCount: number;
  aiAnalyzedRepoCount: number;
}

export interface UseGistSyncActionsReturn {
  isAuthenticated: boolean;
  ownerLogin: string | null;
  config: GistSyncConfig;
  isBound: boolean;
  isOwnerMismatch: boolean;
  localStats: GistSyncLocalStats;
  passphrase: string;
  setPassphrase: (value: string) => void;
  setEncryptionEnabled: (enabled: boolean) => void;
  isCreating: boolean;
  isBinding: boolean;
  isPushing: boolean;
  isPulling: boolean;
  isRestoring: boolean;
  isBusy: boolean;
  lastError: string | null;
  clearError: () => void;
  pendingInspection: RemoteGistSyncInspection | null;
  createAndBind: () => Promise<boolean>;
  bindManifest: (gistIdInput: string) => Promise<boolean>;
  unbind: () => Promise<boolean>;
  push: () => Promise<boolean>;
  preparePull: () => Promise<RemoteGistSyncInspection | null>;
  cancelPull: () => void;
  confirmRestore: (options?: GistSyncRestoreOptions) => Promise<boolean>;
}

function formatGistSyncError(
  error: GistSyncError,
  t: ReturnType<typeof useT>,
  resolveError: (err: unknown) => string,
): string {
  switch (error.code) {
    case 'invalid_gist_id':
      return t('gistSync.error-invalid-gist-id');
    case 'missing_gist_scope':
      return t('gistSync.error-missing-gist-scope');
    case 'not_found':
      return t('gistSync.error-not-found');
    case 'not_owner':
      return t('gistSync.error-not-owner');
    case 'not_secret':
      return t('gistSync.error-not-secret');
    case 'invalid_manifest':
      return t('gistSync.error-invalid-manifest');
    case 'corrupted_module':
      return t('gistSync.error-corrupted-module');
    case 'missing_shard':
      return t('gistSync.error-missing-shard');
    case 'passphrase_required':
      return t('gistSync.error-passphrase-required');
    case 'decryption_failed':
      return t('gistSync.error-decryption-failed');
    case 'crypto_unavailable':
      return t('gistSync.error-crypto-unavailable');
    case 'pull_required':
      return t('gistSync.error-pull-required');
    case 'conflict':
      return t('gistSync.error-conflict');
    default:
      return resolveError(error);
  }
}

export const useGistSyncActions = (): UseGistSyncActionsReturn => {
  const t = useT('settings');
  const resolveError = useUserFacingError();
  const dialog = useOptionalDialog();
  const toast = useCallback(
    (message: string, type: 'success' | 'error' | 'info' | 'warning' = 'info') => {
      dialog?.toast(message, type);
    },
    [dialog],
  );
  const confirm = useCallback(
    async (
      title: string,
      message: string,
      options?: { confirmText?: string; type?: 'danger' | 'warning' | 'info' },
    ) => {
      if (!dialog) return true;
      return dialog.confirm(title, message, options);
    },
    [dialog],
  );

  const storeState = useAppStore(
    useShallow((state) => ({
      user: state.user,
      githubToken: state.githubToken,
      isAuthenticated: state.isAuthenticated,
      gistSyncConfig: state.gistSyncConfig,
      repositories: state.repositories,
      customCategories: state.customCategories,
      releaseSubscriptions: state.releaseSubscriptions,
      setGistSyncConfig: state.setGistSyncConfig,
      resetGistSyncConfig: state.resetGistSyncConfig,
    })),
  );

  // Passphrase is kept strictly in memory and never persisted to IndexedDB/localStorage.
  const [passphrase, setPassphrase] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [isBinding, setIsBinding] = useState(false);
  const [isPushing, setIsPushing] = useState(false);
  const [isPulling, setIsPulling] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const [pendingInspection, setPendingInspection] = useState<RemoteGistSyncInspection | null>(null);

  const inFlightRef = useRef(false);

  const ownerLogin = storeState.user?.login ?? null;
  const isAuthenticated = Boolean(
    storeState.isAuthenticated && storeState.githubToken && ownerLogin,
  );
  const config = useMemo(
    () => storeState.gistSyncConfig ?? createDefaultGistSyncConfig(),
    [storeState.gistSyncConfig],
  );
  const isBound = Boolean(config.manifestGistId);
  const isOwnerMismatch = Boolean(
    isBound &&
    ownerLogin &&
    config.ownerLogin &&
    config.ownerLogin.toLowerCase() !== ownerLogin.toLowerCase(),
  );

  const localStats = useMemo<GistSyncLocalStats>(() => {
    const repositories = storeState.repositories ?? [];
    const customCategories = storeState.customCategories ?? [];
    const releaseSubscriptionCount =
      storeState.releaseSubscriptions instanceof Set ? storeState.releaseSubscriptions.size : 0;
    const annotations = extractAnnotationsModulePayload(repositories);
    const aiAnalysis = extractAiAnalysisModulePayload(repositories);
    return {
      customCategoryCount: customCategories.length,
      releaseSubscriptionCount,
      annotatedRepoCount: annotations.items.length,
      aiAnalyzedRepoCount: aiAnalysis.items.length,
    };
  }, [storeState.customCategories, storeState.releaseSubscriptions, storeState.repositories]);

  const clearError = useCallback(() => {
    setLastError(null);
  }, []);

  const setEncryptionEnabled = useCallback(
    (enabled: boolean) => {
      storeState.setGistSyncConfig({ encryptionEnabled: enabled });
      if (!enabled) {
        setPassphrase('');
      }
      setLastError(null);
    },
    [storeState],
  );

  const requireGitHubClient = useCallback(() => {
    const latest = useAppStore.getState();
    const login = latest.user?.login ?? null;
    const token = latest.githubToken;
    if (!latest.isAuthenticated || !token || !login) {
      const msg = t('gistSync.error-not-authenticated');
      setLastError(msg);
      toast(msg, 'error');
      return null;
    }
    return {
      client: createGitHubApiService(token),
      login,
      latestState: latest,
    };
  }, [t, toast]);

  const createAndBind = useCallback(async (): Promise<boolean> => {
    if (inFlightRef.current) return false;
    const auth = requireGitHubClient();
    if (!auth) return false;

    const encryptionEnabled = auth.latestState.gistSyncConfig.encryptionEnabled;
    if (encryptionEnabled && !passphrase.trim()) {
      const msg = t('gistSync.error-passphrase-required-to-encrypt');
      setLastError(msg);
      toast(msg, 'error');
      return false;
    }

    inFlightRef.current = true;
    setIsCreating(true);
    setLastError(null);
    try {
      const nextConfig = await bootstrapGistSync(auth.client, auth.latestState, auth.login, {
        passphrase: encryptionEnabled ? passphrase.trim() : undefined,
      });
      storeState.setGistSyncConfig(nextConfig);
      toast(t('gistSync.toast-create-success'), 'success');
      return true;
    } catch (err) {
      const syncErr = classifyGistApiError(err, { operation: 'create' });
      const message = formatGistSyncError(syncErr, t, resolveError);
      setLastError(message);
      toast(message, 'error');
      return false;
    } finally {
      inFlightRef.current = false;
      setIsCreating(false);
    }
  }, [passphrase, requireGitHubClient, resolveError, storeState, t, toast]);

  const bindManifest = useCallback(
    async (gistIdInput: string): Promise<boolean> => {
      if (inFlightRef.current) return false;
      const auth = requireGitHubClient();
      if (!auth) return false;

      inFlightRef.current = true;
      setIsBinding(true);
      setLastError(null);
      try {
        const nextConfig = await bindExistingManifestGist(auth.client, gistIdInput, auth.login);
        storeState.setGistSyncConfig(nextConfig);
        toast(t('gistSync.toast-bind-success'), 'success');
        return true;
      } catch (err) {
        const syncErr = classifyGistApiError(err, { operation: 'read' });
        const message = formatGistSyncError(syncErr, t, resolveError);
        setLastError(message);
        toast(message, 'error');
        return false;
      } finally {
        inFlightRef.current = false;
        setIsBinding(false);
      }
    },
    [requireGitHubClient, resolveError, storeState, t, toast],
  );

  const unbind = useCallback(async (): Promise<boolean> => {
    if (inFlightRef.current) return false;
    const confirmed = await confirm(
      t('gistSync.unbind-confirm-title'),
      t('gistSync.unbind-confirm-desc'),
      {
        type: 'danger',
        confirmText: t('gistSync.unbind-button'),
      },
    );
    if (!confirmed) return false;

    storeState.resetGistSyncConfig();
    setPassphrase('');
    setPendingInspection(null);
    setLastError(null);
    toast(t('gistSync.toast-unbind-success'), 'success');
    return true;
  }, [confirm, storeState, t, toast]);

  const push = useCallback(async (): Promise<boolean> => {
    if (inFlightRef.current) return false;
    const auth = requireGitHubClient();
    if (!auth) return false;

    const currentConfig = auth.latestState.gistSyncConfig;
    if (currentConfig.encryptionEnabled && !passphrase.trim()) {
      const msg = t('gistSync.error-passphrase-required-to-encrypt');
      setLastError(msg);
      toast(msg, 'error');
      return false;
    }

    inFlightRef.current = true;
    setIsPushing(true);
    setLastError(null);
    try {
      const result = await pushGistSync(auth.client, auth.latestState, currentConfig, auth.login, {
        passphrase: currentConfig.encryptionEnabled ? passphrase.trim() : undefined,
      });
      storeState.setGistSyncConfig(result.config);
      if (result.updatedModules.length === 0) {
        toast(t('gistSync.toast-push-up-to-date'), 'success');
      } else {
        toast(
          t('gistSync.toast-push-success', {
            updated: result.updatedModules.length,
            skipped: result.skippedModules.length,
          }),
          'success',
        );
      }
      return true;
    } catch (err) {
      const syncErr = classifyGistApiError(err, { operation: 'update' });
      const message = formatGistSyncError(syncErr, t, resolveError);
      setLastError(message);
      toast(message, 'error');
      return false;
    } finally {
      inFlightRef.current = false;
      setIsPushing(false);
    }
  }, [passphrase, requireGitHubClient, resolveError, storeState, t, toast]);

  const preparePull = useCallback(async (): Promise<RemoteGistSyncInspection | null> => {
    if (inFlightRef.current) return null;
    const auth = requireGitHubClient();
    if (!auth) return null;

    inFlightRef.current = true;
    setIsPulling(true);
    setLastError(null);
    try {
      const inspection = await inspectRemoteGistSync(
        auth.client,
        auth.latestState.gistSyncConfig,
        auth.login,
        {
          passphrase: passphrase.trim() || undefined,
        },
      );
      setPendingInspection(inspection);
      return inspection;
    } catch (err) {
      const syncErr = classifyGistApiError(err, { operation: 'read' });
      const message = formatGistSyncError(syncErr, t, resolveError);
      setLastError(message);
      toast(message, 'error');
      return null;
    } finally {
      inFlightRef.current = false;
      setIsPulling(false);
    }
  }, [passphrase, requireGitHubClient, resolveError, t, toast]);

  const cancelPull = useCallback(() => {
    setPendingInspection(null);
  }, []);

  const confirmRestore = useCallback(
    async (options?: GistSyncRestoreOptions): Promise<boolean> => {
      if (!pendingInspection || inFlightRef.current) return false;
      inFlightRef.current = true;
      setIsRestoring(true);
      setLastError(null);
      try {
        const latestState = useAppStore.getState();
        const patch = buildGistSyncRestorePatch(latestState, pendingInspection.bundle, {
          keepCurrentWebDAV: options?.keepCurrentWebDAV ?? true,
        });
        // Single atomic store update: restores non-reproducible data and unlocks push.
        useAppStore.setState({
          ...patch,
          gistSyncConfig: pendingInspection.nextConfig,
        });
        const { summary } = pendingInspection;
        setPendingInspection(null);
        toast(
          t('gistSync.toast-restore-success', {
            annotations: summary.annotatedRepoCount,
            ai: summary.aiAnalyzedRepoCount,
            categories: summary.customCategoryCount,
          }),
          'success',
        );
        return true;
      } catch (err) {
        const syncErr = classifyGistApiError(err);
        const message = formatGistSyncError(syncErr, t, resolveError);
        setLastError(message);
        toast(message, 'error');
        return false;
      } finally {
        inFlightRef.current = false;
        setIsRestoring(false);
      }
    },
    [pendingInspection, resolveError, t, toast],
  );

  const isBusy = isCreating || isBinding || isPushing || isPulling || isRestoring;

  return {
    isAuthenticated,
    ownerLogin,
    config,
    isBound,
    isOwnerMismatch,
    localStats,
    passphrase,
    setPassphrase,
    setEncryptionEnabled,
    isCreating,
    isBinding,
    isPushing,
    isPulling,
    isRestoring,
    isBusy,
    lastError,
    clearError,
    pendingInspection,
    createAndBind,
    bindManifest,
    unbind,
    push,
    preparePull,
    cancelPull,
    confirmRestore,
  };
};

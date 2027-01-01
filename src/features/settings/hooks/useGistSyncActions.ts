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
  computeGistSyncRestoreDiff,
  extractAiAnalysisModulePayload,
  extractAnnotationsModulePayload,
  GIST_SYNC_MODULE_KEYS,
  type GistSyncRestoreDiff,
  type GistSyncRestoreOptions,
} from '../application/gistSyncSchema';
import {
  bindExistingManifestGist,
  bootstrapGistSync,
  classifyGistApiError,
  inspectRemoteGistManifest,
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

export interface PendingGistConflict {
  remoteUpdatedAt: string;
  localUpdatedAt: string | null;
  remoteEncrypted: boolean;
  inspection: RemoteGistSyncInspection | null;
  remoteSummary: {
    customCategoryCount: number | null;
    releaseSubscriptionCount: number | null;
    annotatedRepoCount: number;
    aiAnalyzedRepoCount: number;
  };
  diff: GistSyncRestoreDiff | null;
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
  remoteHasEncryptedModules: boolean;
  decryptionRequested: boolean;
  isCreating: boolean;
  isBinding: boolean;
  isPushing: boolean;
  isPulling: boolean;
  isRestoring: boolean;
  isResolvingConflict: boolean;
  isBusy: boolean;
  lastError: string | null;
  clearError: () => void;
  pendingInspection: RemoteGistSyncInspection | null;
  pendingRestoreDiff: GistSyncRestoreDiff | null;
  pendingConflict: PendingGistConflict | null;
  createAndBind: () => Promise<boolean>;
  bindManifest: (gistIdInput: string) => Promise<boolean>;
  unbind: () => Promise<boolean>;
  push: () => Promise<boolean>;
  preparePull: (overridePassphrase?: string) => Promise<RemoteGistSyncInspection | null>;
  cancelPull: () => void;
  confirmRestore: (options?: GistSyncRestoreOptions) => Promise<boolean>;
  cancelConflict: () => void;
  resolveConflictMergeAndPush: (overridePassphrase?: string) => Promise<boolean>;
  resolveConflictPullRestore: (overridePassphrase?: string) => Promise<boolean>;
  resolveConflictForceOverwrite: () => Promise<boolean>;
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
  const [decryptionRequested, setDecryptionRequested] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [isBinding, setIsBinding] = useState(false);
  const [isPushing, setIsPushing] = useState(false);
  const [isPulling, setIsPulling] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const [isResolvingConflict, setIsResolvingConflict] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const [pendingInspection, setPendingInspection] = useState<RemoteGistSyncInspection | null>(null);
  const [pendingConflict, setPendingConflict] = useState<PendingGistConflict | null>(null);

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

  const remoteHasEncryptedModules = useMemo(
    () =>
      Boolean(
        pendingConflict?.remoteEncrypted ||
        decryptionRequested ||
        GIST_SYNC_MODULE_KEYS.some((key) => config.modules[key]?.encrypted),
      ),
    [config.modules, decryptionRequested, pendingConflict?.remoteEncrypted],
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

  const pendingRestoreDiff = useMemo<GistSyncRestoreDiff | null>(() => {
    if (!pendingInspection) return null;
    return computeGistSyncRestoreDiff(
      {
        ...useAppStore.getState(),
        customCategories: storeState.customCategories,
        releaseSubscriptions: storeState.releaseSubscriptions,
        repositories: storeState.repositories,
      },
      pendingInspection.bundle,
    );
  }, [
    pendingInspection,
    storeState.customCategories,
    storeState.releaseSubscriptions,
    storeState.repositories,
  ]);

  const clearError = useCallback(() => {
    setLastError(null);
  }, []);

  const setEncryptionEnabled = useCallback(
    (enabled: boolean) => {
      storeState.setGistSyncConfig({ encryptionEnabled: enabled });
      // Do not clear in-memory passphrase when turning off encryption:
      // users may still need it to decrypt an already-encrypted remote backup.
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
      setDecryptionRequested(false);
      toast(t('gistSync.toast-create-success'), 'success');
      return true;
    } catch (err) {
      const syncErr = classifyGistApiError(err);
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
        setDecryptionRequested(false);
        toast(t('gistSync.toast-bind-success'), 'success');
        return true;
      } catch (err) {
        const syncErr = classifyGistApiError(err);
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
    setDecryptionRequested(false);
    setPendingInspection(null);
    setPendingConflict(null);
    setLastError(null);
    toast(t('gistSync.toast-unbind-success'), 'success');
    return true;
  }, [confirm, storeState, t, toast]);

  const executePushWithDowngradeGuard = useCallback(
    async (
      auth: NonNullable<ReturnType<typeof requireGitHubClient>>,
      pushOptions: { forceOverwrite?: boolean; overridePassphrase?: string } = {},
    ) => {
      const currentConfig = auth.latestState.gistSyncConfig;
      const activePassphrase = (pushOptions.overridePassphrase ?? passphrase).trim();
      const pushPassphrase = currentConfig.encryptionEnabled ? activePassphrase : undefined;

      try {
        return await pushGistSync(auth.client, auth.latestState, currentConfig, auth.login, {
          passphrase: pushPassphrase,
          forceOverwrite: pushOptions.forceOverwrite,
        });
      } catch (err) {
        const syncErr = classifyGistApiError(err);
        if (syncErr.isEncryptionDowngrade && !currentConfig.encryptionEnabled) {
          const confirmed = await confirm(
            t('gistSync.downgrade-confirm-title'),
            t('gistSync.downgrade-confirm-desc'),
            {
              type: 'warning',
              confirmText: t('gistSync.downgrade-confirm-button'),
            },
          );
          if (!confirmed) {
            setDecryptionRequested(true);
            return null;
          }
          return await pushGistSync(auth.client, auth.latestState, currentConfig, auth.login, {
            passphrase: undefined,
            forceOverwrite: pushOptions.forceOverwrite,
            allowEncryptionDowngrade: true,
          });
        }
        throw syncErr;
      }
    },
    [confirm, passphrase, t],
  );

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
      const result = await executePushWithDowngradeGuard(auth);
      if (!result) {
        return false;
      }
      storeState.setGistSyncConfig(result.config);
      setPendingConflict(null);
      setDecryptionRequested(false);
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
      const syncErr = classifyGistApiError(err);
      if (syncErr.code === 'conflict') {
        try {
          const meta = await inspectRemoteGistManifest(auth.client, currentConfig, auth.login);
          let inspection: RemoteGistSyncInspection | null = null;
          let diff: GistSyncRestoreDiff | null = null;
          if (!meta.anyEncrypted || passphrase.trim()) {
            try {
              inspection = await inspectRemoteGistSync(auth.client, currentConfig, auth.login, {
                passphrase: passphrase.trim() || undefined,
              });
              diff = computeGistSyncRestoreDiff(auth.latestState, inspection.bundle);
            } catch (inspectErr) {
              const classified = classifyGistApiError(inspectErr);
              if (
                classified.code === 'passphrase_required' ||
                classified.code === 'decryption_failed'
              ) {
                setDecryptionRequested(true);
              }
            }
          } else if (meta.anyEncrypted) {
            setDecryptionRequested(true);
          }

          setPendingConflict({
            remoteUpdatedAt: meta.manifestUpdatedAt,
            localUpdatedAt: currentConfig.lastManifestUpdatedAt,
            remoteEncrypted: meta.anyEncrypted,
            inspection,
            remoteSummary: inspection
              ? {
                  customCategoryCount: inspection.summary.customCategoryCount,
                  releaseSubscriptionCount: inspection.summary.releaseSubscriptionCount,
                  annotatedRepoCount: inspection.summary.annotatedRepoCount,
                  aiAnalyzedRepoCount: inspection.summary.aiAnalyzedRepoCount,
                }
              : {
                  customCategoryCount: null,
                  releaseSubscriptionCount: null,
                  annotatedRepoCount: meta.manifest.modules.annotations.itemCount,
                  aiAnalyzedRepoCount: meta.manifest.modules.aiAnalysis.itemCount,
                },
            diff,
          });
          setLastError(null);
          return false;
        } catch (metaErr) {
          const classified = classifyGistApiError(metaErr);
          const message = formatGistSyncError(classified, t, resolveError);
          setLastError(message);
          toast(message, 'error');
          return false;
        }
      }

      if (syncErr.code === 'passphrase_required' || syncErr.code === 'decryption_failed') {
        setDecryptionRequested(true);
      }
      const message = formatGistSyncError(syncErr, t, resolveError);
      setLastError(message);
      toast(message, 'error');
      return false;
    } finally {
      inFlightRef.current = false;
      setIsPushing(false);
    }
  }, [
    executePushWithDowngradeGuard,
    passphrase,
    requireGitHubClient,
    resolveError,
    storeState,
    t,
    toast,
  ]);

  const preparePull = useCallback(
    async (overridePassphrase?: string): Promise<RemoteGistSyncInspection | null> => {
      if (inFlightRef.current) return null;
      const auth = requireGitHubClient();
      if (!auth) return null;

      const effectivePassphrase = (overridePassphrase ?? passphrase).trim();

      inFlightRef.current = true;
      setIsPulling(true);
      setLastError(null);
      try {
        const inspection = await inspectRemoteGistSync(
          auth.client,
          auth.latestState.gistSyncConfig,
          auth.login,
          {
            passphrase: effectivePassphrase || undefined,
          },
        );
        if (overridePassphrase !== undefined) {
          setPassphrase(overridePassphrase);
        }
        setDecryptionRequested(false);
        setPendingInspection(inspection);
        return inspection;
      } catch (err) {
        const syncErr = classifyGistApiError(err);
        if (syncErr.code === 'passphrase_required' || syncErr.code === 'decryption_failed') {
          setDecryptionRequested(true);
        }
        const message = formatGistSyncError(syncErr, t, resolveError);
        setLastError(message);
        toast(message, 'error');
        return null;
      } finally {
        inFlightRef.current = false;
        setIsPulling(false);
      }
    },
    [passphrase, requireGitHubClient, resolveError, t, toast],
  );

  const cancelPull = useCallback(() => {
    setPendingInspection(null);
  }, []);

  const cancelConflict = useCallback(() => {
    setPendingConflict(null);
  }, []);

  const confirmRestore = useCallback(
    async (options?: GistSyncRestoreOptions): Promise<boolean> => {
      if (!pendingInspection || inFlightRef.current) return false;
      inFlightRef.current = true;
      setIsRestoring(true);
      setLastError(null);
      try {
        const latestState = useAppStore.getState();
        const mode = options?.mode ?? 'merge';
        const patch = buildGistSyncRestorePatch(latestState, pendingInspection.bundle, {
          keepCurrentWebDAV: options?.keepCurrentWebDAV ?? true,
          mode,
        });
        // Single atomic store update: restores non-reproducible data and unlocks push.
        useAppStore.setState({
          ...patch,
          gistSyncConfig: pendingInspection.nextConfig,
        });
        const { summary } = pendingInspection;
        setPendingInspection(null);
        setPendingConflict(null);
        setDecryptionRequested(false);
        toast(
          t(
            mode === 'merge'
              ? 'gistSync.toast-restore-merge-success'
              : 'gistSync.toast-restore-success',
            {
              annotations: summary.annotatedRepoCount,
              ai: summary.aiAnalyzedRepoCount,
              categories: summary.customCategoryCount,
            },
          ),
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

  const resolveConflictMergeAndPush = useCallback(
    async (overridePassphrase?: string): Promise<boolean> => {
      if (!pendingConflict || inFlightRef.current) return false;
      const auth = requireGitHubClient();
      if (!auth) return false;

      const effectivePassphrase = (overridePassphrase ?? passphrase).trim();
      if (pendingConflict.remoteEncrypted && !effectivePassphrase && !pendingConflict.inspection) {
        setDecryptionRequested(true);
        const msg = t('gistSync.error-passphrase-required');
        setLastError(msg);
        toast(msg, 'error');
        return false;
      }

      inFlightRef.current = true;
      setIsResolvingConflict(true);
      setLastError(null);
      try {
        const inspection =
          pendingConflict.inspection ??
          (await inspectRemoteGistSync(auth.client, auth.latestState.gistSyncConfig, auth.login, {
            passphrase: effectivePassphrase || undefined,
          }));

        if (overridePassphrase !== undefined) {
          setPassphrase(overridePassphrase);
        }

        const latestState = useAppStore.getState();
        const mergedPatch = buildGistSyncRestorePatch(latestState, inspection.bundle, {
          keepCurrentWebDAV: true,
          mode: 'merge',
        });
        const nextLocalState = {
          ...latestState,
          ...mergedPatch,
          gistSyncConfig: {
            ...inspection.nextConfig,
            encryptionEnabled: latestState.gistSyncConfig.encryptionEnabled,
          },
        };
        useAppStore.setState({
          ...mergedPatch,
          gistSyncConfig: nextLocalState.gistSyncConfig,
        });

        const pushResult = await executePushWithDowngradeGuard(
          {
            ...auth,
            latestState: nextLocalState,
          },
          {
            forceOverwrite: true,
            overridePassphrase: effectivePassphrase || undefined,
          },
        );
        if (!pushResult) {
          return false;
        }
        storeState.setGistSyncConfig(pushResult.config);
        setPendingConflict(null);
        setDecryptionRequested(false);
        toast(
          t('gistSync.toast-merge-push-success', {
            updated: pushResult.updatedModules.length,
          }),
          'success',
        );
        return true;
      } catch (err) {
        const syncErr = classifyGistApiError(err);
        if (syncErr.code === 'passphrase_required' || syncErr.code === 'decryption_failed') {
          setDecryptionRequested(true);
        }
        const message = formatGistSyncError(syncErr, t, resolveError);
        setLastError(message);
        toast(message, 'error');
        return false;
      } finally {
        inFlightRef.current = false;
        setIsResolvingConflict(false);
      }
    },
    [
      executePushWithDowngradeGuard,
      passphrase,
      pendingConflict,
      requireGitHubClient,
      resolveError,
      storeState,
      t,
      toast,
    ],
  );

  const resolveConflictPullRestore = useCallback(
    async (overridePassphrase?: string): Promise<boolean> => {
      if (!pendingConflict || inFlightRef.current) return false;
      if (pendingConflict.inspection) {
        setPendingInspection(pendingConflict.inspection);
        setPendingConflict(null);
        return true;
      }
      const inspection = await preparePull(overridePassphrase);
      if (inspection) {
        setPendingConflict(null);
        return true;
      }
      return false;
    },
    [pendingConflict, preparePull],
  );

  const resolveConflictForceOverwrite = useCallback(async (): Promise<boolean> => {
    if (!pendingConflict || inFlightRef.current) return false;
    const auth = requireGitHubClient();
    if (!auth) return false;

    const currentConfig = auth.latestState.gistSyncConfig;
    if (currentConfig.encryptionEnabled && !passphrase.trim()) {
      const msg = t('gistSync.error-passphrase-required-to-encrypt');
      setLastError(msg);
      toast(msg, 'error');
      return false;
    }

    const confirmed = await confirm(
      t('gistSync.force-overwrite-confirm-title'),
      t('gistSync.force-overwrite-confirm-desc'),
      {
        type: 'danger',
        confirmText: t('gistSync.conflict-force-overwrite-button'),
      },
    );
    if (!confirmed) return false;

    inFlightRef.current = true;
    setIsResolvingConflict(true);
    setLastError(null);
    try {
      const result = await executePushWithDowngradeGuard(auth, { forceOverwrite: true });
      if (!result) return false;
      storeState.setGistSyncConfig(result.config);
      setPendingConflict(null);
      setDecryptionRequested(false);
      toast(
        t('gistSync.toast-push-success', {
          updated: result.updatedModules.length,
          skipped: result.skippedModules.length,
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
      setIsResolvingConflict(false);
    }
  }, [
    confirm,
    executePushWithDowngradeGuard,
    passphrase,
    pendingConflict,
    requireGitHubClient,
    resolveError,
    storeState,
    t,
    toast,
  ]);

  const isBusy =
    isCreating || isBinding || isPushing || isPulling || isRestoring || isResolvingConflict;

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
    remoteHasEncryptedModules,
    decryptionRequested,
    isCreating,
    isBinding,
    isPushing,
    isPulling,
    isRestoring,
    isResolvingConflict,
    isBusy,
    lastError,
    clearError,
    pendingInspection,
    pendingRestoreDiff,
    pendingConflict,
    createAndBind,
    bindManifest,
    unbind,
    push,
    preparePull,
    cancelPull,
    confirmRestore,
    cancelConflict,
    resolveConflictMergeAndPush,
    resolveConflictPullRestore,
    resolveConflictForceOverwrite,
  };
};

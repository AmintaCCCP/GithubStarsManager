import { useT } from '../../../i18n/useT';
import { useUserFacingError } from '../../../utils/userFacingError';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { Category } from '../../../types';
import { useAppStore } from '../../../store/useAppStore';
import { useDialog } from '../../../hooks/useDialog';
import { backend } from '../../../services/backendAdapter';
import { findConflictingWebdavProfile } from '../../../services/profileStorage';
import { normalizeBackendUrl } from '../../../utils/backendUrl';
import {
  clearPendingBackendSecret,
  writePendingBackendSecret,
  writeSessionBackendSecret,
} from '../../../store/persistence/authStorage';
import {
  syncLocalGitHubTokenToBackend,
  tryRestoreAuthFromBackend,
} from '../../../services/autoSync';

type BackendStatus = 'connected' | 'disconnected' | 'checking' | 'auth_failed';

export type BackendSettingsField = 'url' | 'secret';
export type BackendSettingsFieldErrors = Partial<Record<BackendSettingsField, string>>;
export type BackendTestResult =
  { ok: true } | { ok: false; fieldErrors?: BackendSettingsFieldErrors };

export interface BackendSettingsActions {
  status: BackendStatus;
  health: { version: string; timestamp: string } | null;
  urlInput: string;
  secretInput: string;
  hasUnsavedChanges: boolean;
  backendAvailable: boolean;
  isTesting: boolean;
  isSaving: boolean;
  savedOfflineNotice: boolean;
  authError: string | null;
  isSyncingToBackend: boolean;
  isSyncingFromBackend: boolean;
  setUrlInput: (value: string) => void;
  setSecretInput: (value: string) => void;
  discardDrafts: () => void;
  saveSettings: () => Promise<BackendTestResult>;
  testConnection: () => Promise<BackendTestResult>;
  syncToBackend: () => Promise<void>;
  syncFromBackend: () => Promise<void>;
}

/**
 * Encapsulates manual settings-panel backend operations. Application-start auth
 * lifecycle remains outside this hook for the later lifecycle extraction work.
 */
export const useBackendSettingsActions = (): BackendSettingsActions => {
  const t = useT('settings');
  const resolveError = useUserFacingError();
  const state = useAppStore(
    useShallow((store) => ({
      repositories: store.repositories,
      releases: store.releases,
      aiConfigs: store.aiConfigs,
      webdavConfigs: store.webdavConfigs,
      activeAIConfig: store.activeAIConfig,
      activeWebDAVConfig: store.activeWebDAVConfig,
      hiddenDefaultCategoryIds: store.hiddenDefaultCategoryIds,
      categoryOrder: store.categoryOrder,
      customCategories: store.customCategories,
      assetFilters: store.assetFilters,
      defaultCategoryOverrides: store.defaultCategoryOverrides,
      collapsedSidebarCategoryCount: store.collapsedSidebarCategoryCount,
      backendApiSecret: store.backendApiSecret,
      user: store.user,
      githubToken: store.githubToken,
      setBackendApiSecret: store.setBackendApiSecret,
      setRepositories: store.setRepositories,
      setReleases: store.setReleases,
      setAIConfigs: store.setAIConfigs,
      setWebDAVConfigs: store.setWebDAVConfigs,
      showDefaultCategory: store.showDefaultCategory,
      hideDefaultCategory: store.hideDefaultCategory,
    })),
  );
  const { toast, confirm } = useDialog();
  const [status, setStatus] = useState<BackendStatus>('disconnected');
  const [health, setHealth] = useState<{ version: string; timestamp: string } | null>(null);
  const [isTesting, setIsTesting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [savedOfflineNotice, setSavedOfflineNotice] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [isSyncingToBackend, setIsSyncingToBackend] = useState(false);
  const [isSyncingFromBackend, setIsSyncingFromBackend] = useState(false);
  const [savedUrl, setSavedUrl] = useState(
    () => backend.configuredUrl?.replace(/\/api$/, '') || '',
  );
  const [urlInput, setUrlInput] = useState(
    () => backend.configuredUrl?.replace(/\/api$/, '') || '',
  );
  const [secretInput, setSecretInput] = useState(state.backendApiSecret || '');
  const [savedSecret, setSavedSecret] = useState(state.backendApiSecret || '');
  const prevStoredSecretRef = useRef(state.backendApiSecret || '');
  const isVerifyingAuthRef = useRef(false);
  const refreshCounterRef = useRef(0);

  useEffect(() => {
    if (isVerifyingAuthRef.current) return;
    const nextStoredSecret = state.backendApiSecret || '';
    if (prevStoredSecretRef.current !== nextStoredSecret) {
      const previousStored = prevStoredSecretRef.current;
      prevStoredSecretRef.current = nextStoredSecret;
      setSavedSecret(nextStoredSecret);
      setSecretInput((current) => (current === previousStored ? nextStoredSecret : current));
    }
  }, [state.backendApiSecret]);

  const checkConnection = useCallback(
    async (syncToken: boolean, preferredUrl?: string, allowAutoDetect = false) => {
      const refreshId = refreshCounterRef.current;
      setStatus('checking');
      try {
        if (allowAutoDetect) {
          await backend.init(preferredUrl, { allowAutoDetect: true });
        } else {
          await backend.init(preferredUrl);
        }
        const healthData = await backend.checkHealth();
        if (refreshCounterRef.current !== refreshId) return false;
        if (healthData) {
          setStatus('connected');
          setHealth({ version: healthData.version, timestamp: healthData.timestamp });
          if (syncToken) void syncLocalGitHubTokenToBackend();
          return true;
        }
      } catch {
        // A disconnected backend must leave the settings screen usable.
      }
      if (refreshCounterRef.current !== refreshId) return false;
      setStatus('disconnected');
      setHealth(null);
      return false;
    },
    [],
  );

  useEffect(() => {
    void checkConnection(true);
  }, [checkConnection]);

  const saveSettings = useCallback(async (): Promise<BackendTestResult> => {
    const trimmedUrl = urlInput.trim();
    if (trimmedUrl && !normalizeBackendUrl(trimmedUrl)) {
      return {
        ok: false,
        fieldErrors: {
          url: t('useBackendSettingsActions.invalid-backend-url-remote-backends-must-use-htt'),
        },
      };
    }

    const previousUrl = backend.backendUrl ?? undefined;
    const previousSecret = state.backendApiSecret;
    const nextSecret = secretInput || null;
    const hadSessionAtStart = Boolean(state.user && state.githubToken);
    const restorePreviousSecret = () => {
      state.setBackendApiSecret(previousSecret);
      prevStoredSecretRef.current = previousSecret || '';
    };
    const authFailureMessage = (code: string | undefined, candidate: string) =>
      !candidate || code === 'AUTH_NOT_CONFIGURED'
        ? t('useBackendSettingsActions.api-secret-missing')
        : t('useBackendSettingsActions.api-secret-invalid');
    const persistPendingCandidate = () => {
      writeSessionBackendSecret(nextSecret);
      writePendingBackendSecret(nextSecret);
      setSavedSecret(secretInput);
    };

    setAuthError(null);
    setSavedOfflineNotice(false);
    setIsSaving(true);
    const refreshId = ++refreshCounterRef.current;

    try {
      if (!trimmedUrl) {
        // Unbinding the backend URL also unbinds its API secret atomically.
        if (typeof backend.saveConfiguredUrl === 'function') {
          backend.saveConfiguredUrl(null);
        }
        state.setBackendApiSecret(null);
        clearPendingBackendSecret();
        prevStoredSecretRef.current = '';
        setSecretInput('');
        setSavedSecret('');
        setSavedUrl('');
        setStatus('disconnected');
        setHealth(null);
        setSavedOfflineNotice(false);
        setAuthError(null);
        toast(t('useBackendSettingsActions.backend-settings-saved'), 'success');
        return { ok: true };
      }

      // Immediately enter checking state and clear stale server health to prevent
      // contradictory green badge + red auth alert while probing.
      setStatus('checking');
      setHealth(null);

      if (typeof backend.probeConnection === 'function') {
        const probeResult = await backend.probeConnection(trimmedUrl, secretInput, {
          allowAutoDetect: false,
        });
        if (refreshCounterRef.current !== refreshId) {
          return { ok: false };
        }

        if (!probeResult.ok) {
          if (probeResult.code === 'BACKEND_UNAVAILABLE') {
            // Offline atomic save: commit URL + pending secret, reset status to disconnected.
            if (typeof backend.saveConfiguredUrl === 'function') {
              backend.saveConfiguredUrl(trimmedUrl);
            }
            persistPendingCandidate();
            setSavedUrl(trimmedUrl);
            setStatus('disconnected');
            setHealth(null);
            setSavedOfflineNotice(true);
            setAuthError(null);
            toast(t('app:backendPanel.saved-offline-notice'), 'info');
            return { ok: true };
          }

          // Auth failure (UNAUTHORIZED / AUTH_NOT_CONFIGURED): abort transaction,
          // keep previously persisted URL and live secret intact.
          restorePreviousSecret();
          const message = authFailureMessage(probeResult.code, secretInput);
          setStatus('auth_failed');
          setHealth(null);
          setSavedOfflineNotice(false);
          setAuthError(message);
          toast(message, 'error');
          return { ok: false, fieldErrors: { secret: message } };
        }

        // Probe passed: commit runtime auth first so init listeners see the new secret.
        state.setBackendApiSecret(nextSecret);
        prevStoredSecretRef.current = secretInput;
        const initTarget = trimmedUrl || probeResult.url;
        const expectedUrl = normalizeBackendUrl(initTarget) ?? initTarget;
        await backend.init(initTarget);
        if (refreshCounterRef.current !== refreshId) {
          restorePreviousSecret();
          if (previousUrl) await backend.init(previousUrl);
          return { ok: false };
        }
        if (!backend.backendUrl || backend.backendUrl !== expectedUrl) {
          // init() failed to attach: keep URL + pending secret saved offline.
          restorePreviousSecret();
          if (previousUrl) await backend.init(previousUrl);
          if (refreshCounterRef.current !== refreshId) {
            return { ok: false };
          }
          if (typeof backend.saveConfiguredUrl === 'function') {
            backend.saveConfiguredUrl(trimmedUrl);
          }
          persistPendingCandidate();
          setSavedUrl(trimmedUrl);
          setStatus('disconnected');
          setHealth(null);
          setSavedOfflineNotice(true);
          setAuthError(null);
          toast(t('app:backendPanel.saved-offline-notice'), 'info');
          return { ok: true };
        }

        if (typeof backend.saveConfiguredUrl === 'function') {
          backend.saveConfiguredUrl(trimmedUrl);
        }
        clearPendingBackendSecret();
        setSavedUrl(trimmedUrl);
        setSavedSecret(secretInput);
        setSavedOfflineNotice(false);
        setAuthError(null);
        setStatus('connected');
        setHealth({
          version: probeResult.health.version,
          timestamp: probeResult.health.timestamp,
        });
        toast(t('useBackendSettingsActions.backend-settings-saved'), 'success');
        if (!hadSessionAtStart) void tryRestoreAuthFromBackend();
        void syncLocalGitHubTokenToBackend();
        return { ok: true };
      }

      // Fallback for environments without probeConnection: synchronously await check + auth.
      const connected = await checkConnection(false, trimmedUrl, false);
      if (refreshCounterRef.current !== refreshId) {
        return { ok: false };
      }
      if (!connected) {
        restorePreviousSecret();
        if (previousUrl) await backend.init(previousUrl);
        if (refreshCounterRef.current !== refreshId) {
          return { ok: false };
        }
        if (typeof backend.saveConfiguredUrl === 'function') {
          backend.saveConfiguredUrl(trimmedUrl);
        }
        persistPendingCandidate();
        setSavedUrl(trimmedUrl);
        setStatus('disconnected');
        setHealth(null);
        setSavedOfflineNotice(true);
        setAuthError(null);
        toast(t('app:backendPanel.saved-offline-notice'), 'info');
        return { ok: true };
      }

      isVerifyingAuthRef.current = true;
      state.setBackendApiSecret(nextSecret);
      prevStoredSecretRef.current = secretInput;
      let authResult: {
        ok: boolean;
        code?: 'AUTH_NOT_CONFIGURED' | 'UNAUTHORIZED' | 'BACKEND_UNAVAILABLE';
      };
      try {
        authResult =
          typeof backend.verifyAuthDetails === 'function'
            ? await backend.verifyAuthDetails()
            : { ok: await backend.verifyAuth() };
      } finally {
        isVerifyingAuthRef.current = false;
      }

      if (refreshCounterRef.current !== refreshId) {
        restorePreviousSecret();
        return { ok: false };
      }

      if (authResult.ok) {
        if (typeof backend.saveConfiguredUrl === 'function') {
          backend.saveConfiguredUrl(trimmedUrl);
        }
        clearPendingBackendSecret();
        setSavedUrl(trimmedUrl);
        setSavedSecret(secretInput);
        setSavedOfflineNotice(false);
        setAuthError(null);
        toast(t('useBackendSettingsActions.backend-settings-saved'), 'success');
        if (!hadSessionAtStart) void tryRestoreAuthFromBackend();
        void syncLocalGitHubTokenToBackend();
        return { ok: true };
      }

      restorePreviousSecret();
      if (previousUrl) await backend.init(previousUrl);
      if (refreshCounterRef.current !== refreshId) {
        return { ok: false };
      }
      const message = authFailureMessage(authResult.code, secretInput);
      setStatus('auth_failed');
      setHealth(null);
      setSavedOfflineNotice(false);
      setAuthError(message);
      toast(message, 'error');
      return { ok: false, fieldErrors: { secret: message } };
    } catch {
      if (refreshCounterRef.current === refreshId) {
        restorePreviousSecret();
        if (previousUrl) await backend.init(previousUrl);
        if (typeof backend.saveConfiguredUrl === 'function') {
          backend.saveConfiguredUrl(trimmedUrl);
        }
        persistPendingCandidate();
        setSavedUrl(trimmedUrl);
        setStatus('disconnected');
        setHealth(null);
        setSavedOfflineNotice(true);
        setAuthError(null);
        toast(t('app:backendPanel.saved-offline-notice'), 'info');
        return { ok: true };
      }
      return { ok: false };
    } finally {
      setIsSaving(false);
    }
  }, [checkConnection, secretInput, state, t, toast, urlInput]);

  const testConnection = useCallback(async (): Promise<BackendTestResult> => {
    const trimmedUrl = urlInput.trim();
    if (trimmedUrl && !normalizeBackendUrl(trimmedUrl)) {
      return {
        ok: false,
        fieldErrors: {
          url: t('useBackendSettingsActions.invalid-backend-url-remote-backends-must-use-htt'),
        },
      };
    }

    // The backend preserves API_SECRET whitespace exactly; do not trim the candidate.
    const candidateSecret = secretInput;
    setIsTesting(true);
    try {
      if (typeof backend.probeConnection === 'function') {
        const probeResult = await backend.probeConnection(
          trimmedUrl || undefined,
          candidateSecret,
          {
            allowAutoDetect: !trimmedUrl,
          },
        );
        if (probeResult.ok) {
          setStatus('connected');
          setHealth({
            version: probeResult.health.version,
            timestamp: probeResult.health.timestamp,
          });
          toast(t('useBackendSettingsActions.backend-connection-successful'), 'success');
          return { ok: true };
        }
        if (probeResult.code === 'BACKEND_UNAVAILABLE') {
          const message = t('useBackendSettingsActions.backend-unreachable');
          toast(message, 'error');
          return { ok: false, fieldErrors: { url: message } };
        }
        const message =
          !candidateSecret || probeResult.code === 'AUTH_NOT_CONFIGURED'
            ? t('useBackendSettingsActions.api-secret-missing')
            : t('useBackendSettingsActions.api-secret-invalid');
        toast(message, 'error');
        return { ok: false, fieldErrors: { secret: message } };
      }

      // Fallback path for environments/tests where probeConnection is not mocked.
      const previousUrl = backend.backendUrl;
      const previousApiSecret = state.backendApiSecret;
      const previousStatus = status;
      const previousHealth = health;
      const connected = await checkConnection(false, trimmedUrl || undefined, !trimmedUrl);
      if (!connected) {
        await backend.init(previousUrl ?? undefined);
        setStatus(previousStatus);
        setHealth(previousHealth);
        const message = t('useBackendSettingsActions.backend-unreachable');
        toast(message, 'error');
        return { ok: false, fieldErrors: { url: message } };
      }

      isVerifyingAuthRef.current = true;
      state.setBackendApiSecret(candidateSecret || null);
      try {
        const authResult: {
          ok: boolean;
          code?: 'AUTH_NOT_CONFIGURED' | 'UNAUTHORIZED' | 'BACKEND_UNAVAILABLE';
        } =
          typeof backend.verifyAuthDetails === 'function'
            ? await backend.verifyAuthDetails()
            : { ok: await backend.verifyAuth() };
        if (!authResult.ok) {
          if (authResult.code === 'BACKEND_UNAVAILABLE') {
            const message = t('useBackendSettingsActions.backend-unreachable');
            toast(message, 'error');
            return { ok: false, fieldErrors: { url: message } };
          }
          const message =
            !candidateSecret || authResult.code === 'AUTH_NOT_CONFIGURED'
              ? t('useBackendSettingsActions.api-secret-missing')
              : t('useBackendSettingsActions.api-secret-invalid');
          toast(message, 'error');
          return { ok: false, fieldErrors: { secret: message } };
        }
        toast(t('useBackendSettingsActions.backend-connection-successful'), 'success');
        return { ok: true };
      } catch (error) {
        const code = (error as { code?: string } | null)?.code;
        const message =
          !candidateSecret || code === 'AUTH_NOT_CONFIGURED'
            ? t('useBackendSettingsActions.api-secret-missing')
            : t('useBackendSettingsActions.api-secret-invalid');
        toast(message, 'error');
        return { ok: false, fieldErrors: { secret: message } };
      } finally {
        state.setBackendApiSecret(previousApiSecret);
        await backend.init(previousUrl ?? undefined);
        setStatus(previousStatus);
        setHealth(previousHealth);
        isVerifyingAuthRef.current = false;
        prevStoredSecretRef.current = previousApiSecret || '';
      }
    } finally {
      setIsTesting(false);
    }
  }, [checkConnection, health, secretInput, state, status, t, toast, urlInput]);

  const syncToBackend = useCallback(async () => {
    if (!backend.isAvailable) {
      toast(t('useBackendSettingsActions.backend-not-available'), 'error');
      return;
    }
    setIsSyncingToBackend(true);
    try {
      const results = await Promise.allSettled([
        backend.syncRepositories(state.repositories),
        backend.syncReleases(state.releases),
        backend.syncAIConfigs(state.aiConfigs),
        backend.syncWebDAVConfigs(state.webdavConfigs),
        backend.syncSettings({
          activeAIConfig: state.activeAIConfig,
          activeWebDAVConfig: state.activeWebDAVConfig,
          hiddenDefaultCategoryIds: state.hiddenDefaultCategoryIds,
          categoryOrder: state.categoryOrder,
          customCategories: state.customCategories,
          assetFilters: state.assetFilters,
          defaultCategoryOverrides: state.defaultCategoryOverrides,
          collapsedSidebarCategoryCount: state.collapsedSidebarCategoryCount,
        }),
      ]);
      const failures = results.filter((result) => result.status === 'rejected');
      const successes = results.filter((result) => result.status === 'fulfilled');
      if (failures.length) {
        console.warn(
          'Some syncs failed:',
          failures.map((failure) => (failure as PromiseRejectedResult).reason),
        );
        toast(
          t('useBackendSettingsActions.partial-sync-failure-v1-failed-v2-succeeded', {
            v1: failures.length,
            v2: successes.length,
          }),
          'error',
        );
      } else {
        toast(
          t('useBackendSettingsActions.synced-to-backend-repos-v1-releases-v2-ai-config', {
            v1: state.repositories.length,
            v2: state.releases.length,
            v3: state.aiConfigs.length,
            v4: state.webdavConfigs.length,
          }),
          'success',
        );
      }
    } catch (error) {
      console.error('Sync to backend failed:', error);
      toast(`${t('useBackendSettingsActions.sync-failed')}: ${resolveError(error)}`, 'error');
    } finally {
      setIsSyncingToBackend(false);
    }
  }, [resolveError, state, t, toast]);

  const syncFromBackend = useCallback(async () => {
    if (!backend.isAvailable) {
      toast(t('useBackendSettingsActions.backend-not-available'), 'error');
      return;
    }
    const confirmed = await confirm(
      t('useBackendSettingsActions.sync-from-backend'),
      t('useBackendSettingsActions.syncing-from-backend-will-overwrite-local-data-c'),
      { type: 'danger', confirmText: t('useBackendSettingsActions.sync-and-overwrite') },
    );
    if (!confirmed) return;
    setIsSyncingFromBackend(true);
    try {
      const [repoData, releaseData, aiConfigData, webdavConfigData, settingsData] =
        await Promise.all([
          backend.fetchRepositories(),
          backend.fetchReleases(),
          backend.fetchAIConfigs(),
          backend.fetchWebDAVConfigs(),
          backend.fetchSettings(),
        ]);
      state.setRepositories(repoData.repositories, { allowEmpty: true });
      state.setReleases(releaseData.releases, { allowEmpty: true });
      state.setAIConfigs(aiConfigData);
      // A target another profile already uses must not be written into this
      // profile's store, or backups from both accounts would overwrite each other.
      const acceptedWebdavConfigs = webdavConfigData.filter((cfg) => {
        const conflict = findConflictingWebdavProfile(cfg.url, cfg.path);
        if (!conflict) return true;
        toast(
          t('useBackendSettingsActions.webdav-sync-conflict-warning', {
            account: conflict.login || conflict.id,
          }),
          'warning',
        );
        return false;
      });
      state.setWebDAVConfigs(acceptedWebdavConfigs);
      const serverHidden = Array.isArray(settingsData.hiddenDefaultCategoryIds)
        ? settingsData.hiddenDefaultCategoryIds
        : [];
      for (const categoryId of serverHidden)
        if (typeof categoryId === 'string') state.hideDefaultCategory(categoryId);
      for (const categoryId of state.hiddenDefaultCategoryIds) {
        if (typeof categoryId === 'string' && !serverHidden.includes(categoryId))
          state.showDefaultCategory(categoryId);
      }
      if (
        settingsData.defaultCategoryOverrides !== null &&
        typeof settingsData.defaultCategoryOverrides === 'object' &&
        !Array.isArray(settingsData.defaultCategoryOverrides)
      ) {
        useAppStore.setState({
          defaultCategoryOverrides: settingsData.defaultCategoryOverrides as Record<
            string,
            Partial<Category>
          >,
        });
      }
      toast(
        t('useBackendSettingsActions.synced-from-backend-repos-v1-releases-v2-ai-conf', {
          v1: repoData.repositories.length,
          v2: releaseData.releases.length,
          v3: aiConfigData.length,
          v4: webdavConfigData.length,
        }),
        'success',
      );
    } catch (error) {
      console.error('Sync from backend failed:', error);
      toast(`${t('useBackendSettingsActions.sync-failed')}: ${resolveError(error)}`, 'error');
    } finally {
      setIsSyncingFromBackend(false);
    }
  }, [confirm, resolveError, state, t, toast]);

  const hasUnsavedChanges = urlInput.trim() !== savedUrl.trim() || secretInput !== savedSecret;

  const discardDrafts = useCallback(() => {
    setUrlInput(savedUrl);
    setSecretInput(savedSecret);
    setAuthError(null);
    if (status === 'auth_failed') {
      void checkConnection(false, savedUrl || undefined);
    }
  }, [checkConnection, savedSecret, savedUrl, status]);

  return {
    status,
    health,
    urlInput,
    secretInput,
    hasUnsavedChanges,
    backendAvailable: backend.isAvailable,
    isTesting,
    isSaving,
    savedOfflineNotice,
    authError,
    isSyncingToBackend,
    isSyncingFromBackend,
    setUrlInput,
    setSecretInput,
    discardDrafts,
    saveSettings,
    testConnection,
    syncToBackend,
    syncFromBackend,
  };
};

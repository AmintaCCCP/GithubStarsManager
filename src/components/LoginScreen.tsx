import { useT } from '../i18n/useT';
import React, { useState, useCallback, useEffect, useId, useRef } from 'react';
import {
  ChevronDown,
  CircleAlert,
  TriangleAlert,
  ArrowLeft,
  ArrowRight,
  Database,
  Key,
  Link,
  LoaderCircle,
  Moon,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import { Github } from './ui/brand-icons';
import { useAppStore } from '../store/useAppStore';
import { resolveTheme } from '../store/selectors';
import { useShallow } from 'zustand/react/shallow';
import { useLoginActions } from '../features/lifecycle/hooks/useLoginActions';
import { normalizeBackendUrl } from '../utils/backendUrl';
import { toUserFacingError } from '../utils/userFacingError';
import { accountIdKey, workspaceHasData } from '../store/helpers/accountWorkspace';
import type { GitHubUser } from '../types';
import { Button } from './ui/button';
import { Card } from './ui/card';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { Input } from './ui/input';
import { PasswordInput } from './ui/password-input';
import { Label } from './ui/label';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { APP_LANGUAGES, type AppLanguage } from '../i18n/languages';
import { formatDate, parseValidDate } from '../i18n/format';
import { CLASSIC_TOKEN_URL, GitHubTokenPermissions } from './GitHubTokenPermissions';
import { cn } from '../lib/utils';

/** GitHub-contribution-heatmap style band across the top of the login card:
 *  deterministic pseudo-random cells with four intensity levels, fading
 *  towards the bottom. Sized for the widest card layout; clipped on narrow ones. */
const HEATMAP_ROWS = 4;
const HEATMAP_COLS = 66;
const HEATMAP_PITCH = 13;
const HEATMAP_CELL = 10;

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const HEATMAP_CELLS = (() => {
  const random = mulberry32(20261001);
  const levelOpacity = [0, 0.07, 0.14, 0.24];
  const rowFade = [1, 0.7, 0.4, 0.15];
  const cells: Array<{ x: number; y: number; opacity: number }> = [];
  for (let row = 0; row < HEATMAP_ROWS; row += 1) {
    for (let col = 0; col < HEATMAP_COLS; col += 1) {
      const roll = random();
      const level = roll < 0.32 ? 0 : roll < 0.62 ? 1 : roll < 0.86 ? 2 : 3;
      const opacity = levelOpacity[level] * rowFade[row];
      if (opacity <= 0) continue;
      cells.push({ x: col * HEATMAP_PITCH, y: row * HEATMAP_PITCH, opacity });
    }
  }
  return cells;
})();

function LoginCardPattern() {
  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute left-6 top-6 h-[49px] w-[calc(100%-48px)] opacity-55 text-tertiary"
    >
      {HEATMAP_CELLS.map((cell, index) => (
        <rect
          key={index}
          x={cell.x}
          y={cell.y}
          width={HEATMAP_CELL}
          height={HEATMAP_CELL}
          rx="2"
          fill="currentColor"
          fillOpacity={cell.opacity}
        />
      ))}
    </svg>
  );
}

export const LoginScreen: React.FC = () => {
  const {
    authenticateWithGitHub,
    configuredBackendUrl,
    restoreBackendSession,
    setupBackendGitHubToken,
    syncBackendData,
    syncTokenToBackend,
  } = useLoginActions();
  const [loginMode, setLoginMode] = useState<'github' | 'backend'>('github');
  const [backendStep, setBackendStep] = useState<'credentials' | 'githubToken'>('credentials');
  const [tokenSetupReason, setTokenSetupReason] = useState<'missing' | 'invalid'>('missing');
  const [token, setToken] = useState('');
  const [backendUrl, setBackendUrl] = useState(() => {
    if (configuredBackendUrl) return configuredBackendUrl.replace(/\/api$/, '');
    // A desktop webview origin (file://, tauri://, …) is not a usable backend
    // address; only a web deployment can share its origin with the backend.
    return /^https?:$/.test(window.location.protocol) ? window.location.origin : '';
  });
  const [backendApiKey, setBackendApiKey] = useState('');
  const [backendGithubToken, setBackendGithubToken] = useState('');
  const [showCredential, setShowCredential] = useState(false);
  const [showPermissionsDisclosure, setShowPermissionsDisclosure] = useState(false);
  const permissionsDisclosureId = useId();
  const [isLoading, setIsLoading] = useState(false);
  const [isRetryingSync, setIsRetryingSync] = useState(false);
  const [pendingAuth, setPendingAuth] = useState<{ token: string; user: GitHubUser } | null>(null);
  const [error, setError] = useState('');
  // Data conflict dialog state for backend login
  const [conflictDialogOpen, setConflictDialogOpen] = useState(false);
  // Ref to resolve the conflict dialog promise
  const conflictResolveRef = useRef<
    ((decision: 'use-backend' | 'keep-local' | 'cancel') => void) | null
  >(null);
  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      conflictResolveRef.current?.('cancel');
      conflictResolveRef.current = null;
    };
  }, []);
  const {
    setUser,
    setGitHubToken,
    setBackendApiSecret,
    backendApiSecret,
    repositories,
    gists,
    starredGists,
    releases,
    forks,
    customCategories,
    categoryOrder,
    hiddenDefaultCategoryIds,
    defaultCategoryOverrides,
    categoryListIdMap,
    lastSync,
    accountWorkspaces,
    language,
    setLanguage,
    themeMode,
    systemTheme,
    setThemeMode,
    syncMode,
    setSyncMode,
  } = useAppStore(
    useShallow((state) => ({
      setUser: state.setUser,
      setGitHubToken: state.setGitHubToken,
      setBackendApiSecret: state.setBackendApiSecret,
      backendApiSecret: state.backendApiSecret,
      repositories: state.repositories,
      gists: state.gists,
      starredGists: state.starredGists,
      releases: state.releases,
      forks: state.forks,
      customCategories: state.customCategories,
      categoryOrder: state.categoryOrder,
      hiddenDefaultCategoryIds: state.hiddenDefaultCategoryIds,
      defaultCategoryOverrides: state.defaultCategoryOverrides,
      categoryListIdMap: state.categoryListIdMap,
      lastSync: state.lastSync,
      accountWorkspaces: state.accountWorkspaces,
      language: state.language,
      setLanguage: state.setLanguage,
      themeMode: state.themeMode,
      systemTheme: state.systemTheme,
      setThemeMode: state.setThemeMode,
      syncMode: state.syncMode,
      setSyncMode: state.setSyncMode,
    })),
  );
  const activeSyncMode = syncMode ?? 'stars';
  const theme = resolveTheme(themeMode, systemTheme);
  const t = useT('login');
  const parkedWorkspaces = Object.values(accountWorkspaces ?? {});
  const cachedRepoCount =
    repositories.length > 0
      ? repositories.length
      : parkedWorkspaces.reduce((total, workspace) => total + workspace.repositories.length, 0);
  const parkedLastSyncs = parkedWorkspaces
    .map((workspace) => workspace.lastSync)
    .filter((value): value is string => typeof value === 'string')
    .sort();
  const cachedLastSync = lastSync ?? parkedLastSyncs[parkedLastSyncs.length - 1] ?? null;
  const cachedLastSyncDate = parseValidDate(cachedLastSync);

  const isBusy = isLoading || isRetryingSync;

  const switchLoginMode = (mode: 'github' | 'backend') => {
    setLoginMode(mode);
    setBackendStep('credentials');
    setTokenSetupReason('missing');
    setShowCredential(false);
    setShowPermissionsDisclosure(false);
    setPendingAuth(null);
    setError('');
  };

  const handleConnect = async () => {
    if (!token.trim()) {
      setError(t('loginScreen.please-enter-a-valid-github-token'));
      return;
    }

    setShowCredential(false);
    setPendingAuth(null);
    setIsLoading(true);
    setError('');

    try {
      const user = await authenticateWithGitHub(token);
      if (!isMountedRef.current) return;

      // syncTokenToBackend checks backend availability itself at call time and
      // returns { ok: true } when the backend is unreachable-by-design; only a
      // real failure keeps LoginScreen mounted with retry/local-continue actions.
      const { ok } = await syncTokenToBackend(token);
      if (!isMountedRef.current) return;
      if (!ok) {
        setPendingAuth({ token, user });
        return;
      }

      setGitHubToken(token);
      setUser(user);
      console.log('Successfully authenticated user:', user);
    } catch (error) {
      if (!isMountedRef.current) return;
      console.error('Authentication failed:', error);
      setError(
        toUserFacingError(error, language, {
          fallback: t('loginScreen.failed-to-authenticate-please-check-your-token'),
        }),
      );
    } finally {
      if (isMountedRef.current) {
        setIsLoading(false);
      }
    }
  };

  const handleRetrySync = async () => {
    if (!pendingAuth || isBusy) return;

    setIsRetryingSync(true);
    setError('');
    try {
      const { ok } = await syncTokenToBackend(pendingAuth.token);
      if (!isMountedRef.current) return;
      if (ok) {
        const { token: verifiedToken, user } = pendingAuth;
        setPendingAuth(null);
        setGitHubToken(verifiedToken);
        setUser(user);
      }
    } catch (error) {
      if (!isMountedRef.current) return;
      console.error('Failed to retry backend token sync:', error);
      setError(
        toUserFacingError(error, language, {
          fallback: t('loginScreen.failed-to-authenticate-please-check-your-token'),
        }),
      );
    } finally {
      if (isMountedRef.current) {
        setIsRetryingSync(false);
      }
    }
  };

  const handleContinueLocally = () => {
    if (!pendingAuth || isBusy) return;
    const { token: verifiedToken, user } = pendingAuth;
    setPendingAuth(null);
    setGitHubToken(verifiedToken);
    setUser(user);
  };

  const handleBackendConnect = async () => {
    const url = backendUrl.trim();
    const apiKey = backendApiKey.trim();
    if (!url || !apiKey) {
      setError(t('loginScreen.please-enter-the-backend-url-and-api-key'));
      return;
    }
    if (!normalizeBackendUrl(url)) {
      setError(t('loginScreen.invalid-backend-url-remote-backends-must-use-htt'));
      return;
    }

    setShowCredential(false);
    setIsLoading(true);
    setError('');
    const previousApiSecret = backendApiSecret;
    setBackendApiSecret(apiKey);

    try {
      const result = await restoreBackendSession(url);
      if (result.status === 'backend-unavailable') {
        setBackendApiSecret(previousApiSecret);
        setError(t('loginScreen.unable-to-connect-to-this-backend-url'));
        return;
      }
      if (result.status === 'unauthorized') {
        setBackendApiSecret(previousApiSecret);
        setError(t('loginScreen.invalid-api-key-please-check-it-and-try-again'));
        return;
      }
      if (result.status === 'restore-failed') {
        setBackendApiSecret(previousApiSecret);
        setError(t('loginScreen.failed-to-read-login-data-from-the-backend'));
        return;
      }
      if (result.status === 'restored-token-invalid') {
        setTokenSetupReason('invalid');
        setBackendStep('githubToken');
        return;
      }
      if (result.status === 'github-token-required') {
        setTokenSetupReason('missing');
        setBackendStep('githubToken');
        return;
      }

      // Backend, auth, and stored token are all proven. Before syncing data,
      // check whether the local client already has data for this account (in
      // current live workspace or parked workspace). If so, ask the user
      // whether to overwrite local data with backend data.
      const nextAccountId = accountIdKey(result.user);
      const parkedWorkspace = nextAccountId ? accountWorkspaces[nextAccountId] : undefined;
      const currentWorkspace = {
        repositories,
        gists,
        starredGists,
        releases,
        forks,
        customCategories,
        categoryOrder,
        hiddenDefaultCategoryIds,
        defaultCategoryOverrides,
        categoryListIdMap,
      };
      const localHasData = workspaceHasData(currentWorkspace) || workspaceHasData(parkedWorkspace);

      if (localHasData) {
        // Show 3-state conflict dialog and wait for user decision
        const decision = await new Promise<'use-backend' | 'keep-local' | 'cancel'>((resolve) => {
          conflictResolveRef.current = resolve;
          setConflictDialogOpen(true);
          setIsLoading(false); // Let user interact with dialog
        });
        if (decision === 'cancel') {
          if (isMountedRef.current) {
            setBackendApiSecret(previousApiSecret);
          }
          return;
        }
        if (!isMountedRef.current) {
          return;
        }
        setIsLoading(true);
        if (decision === 'use-backend') {
          await syncBackendData();
        }
        // For 'use-backend' and 'keep-local', complete login with backend credentials
      } else {
        // No conflict: sync backend data directly
        await syncBackendData();
      }

      setGitHubToken(result.githubToken);
      setUser(result.user);
    } catch (error) {
      console.error('Backend sign-in failed:', error);
      setBackendApiSecret(previousApiSecret);
      setError(
        toUserFacingError(error, language, {
          fallback: t('loginScreen.sign-in-failed-please-try-again'),
        }),
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleBackendTokenSetup = async () => {
    const githubToken = backendGithubToken.trim();
    if (!githubToken) {
      setError(t('loginScreen.please-enter-a-valid-github-access-token'));
      return;
    }

    setShowCredential(false);
    setIsLoading(true);
    setError('');
    try {
      const user = await setupBackendGitHubToken(githubToken);
      await syncBackendData();
      setGitHubToken(githubToken);
      setUser(user);
    } catch (error) {
      console.error('Backend token setup failed:', error);
      setError(
        toUserFacingError(error, language, {
          fallback: t('loginScreen.setup-failed-please-try-again'),
        }),
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleKeyPress = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !isBusy) {
      if (loginMode === 'github') {
        void handleConnect();
      } else if (backendStep === 'githubToken') {
        void handleBackendTokenSetup();
      } else {
        void handleBackendConnect();
      }
    }
  };

  const handleConflictConfirm = useCallback(() => {
    setConflictDialogOpen(false);
    conflictResolveRef.current?.('use-backend');
    conflictResolveRef.current = null;
  }, []);

  const handleConflictKeepLocal = useCallback(() => {
    setConflictDialogOpen(false);
    conflictResolveRef.current?.('keep-local');
    conflictResolveRef.current = null;
  }, []);

  const handleConflictCancel = useCallback(() => {
    setConflictDialogOpen(false);
    conflictResolveRef.current?.('cancel');
    conflictResolveRef.current = null;
  }, []);

  const showsTokenPermissions = loginMode === 'github' || backendStep === 'githubToken';

  return (
    <div className="relative flex min-h-screen flex-col bg-navigator text-foreground transition-colors duration-base">
      <div className="relative z-toolbar flex w-full shrink-0 items-center justify-end px-4 pt-3.5 sm:px-6">
        <div aria-hidden className="titlebar-drag-region hd-drag absolute inset-0" />
        <header className="titlebar-no-drag hd-btns relative flex items-center gap-1.5">
          <Select value={language} onValueChange={(value) => setLanguage(value as AppLanguage)}>
            <SelectTrigger
              aria-label={t('loginScreen.interface-language')}
              className="h-control w-[140px] rounded-md border-0 bg-raised px-2.5 text-label-sm shadow-elev-0 hover:bg-fill-hover"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {APP_LANGUAGES.map((definition) => (
                <SelectItem key={definition.code} value={definition.code}>
                  {definition.nativeName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-control rounded-md bg-raised text-secondary shadow-elev-0 hover:bg-fill-hover hover:text-foreground"
                onClick={() => setThemeMode(theme === 'light' ? 'dark' : 'light')}
                aria-label={t('loginScreen.toggle-theme')}
              >
                {theme === 'light' ? <Moon className="size-4" /> : <Sun className="size-4" />}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t('loginScreen.toggle-theme')}</TooltipContent>
          </Tooltip>
        </header>
      </div>

      <div className="flex flex-1 items-center justify-center px-4 pb-6 pt-2 sm:px-6">
        <main
          id="main-content"
          tabIndex={-1}
          className="relative w-full max-w-[450px] focus:outline-none"
        >
          <div className="mb-4 text-center">
            <div className="mx-auto mb-2.5 flex size-11 items-center justify-center overflow-hidden rounded-lg bg-paper shadow-elev-0">
              <img
                src="./icon.png"
                alt="GitHub Stars Manager" // i18n-allow-literal
                className="h-full w-full object-cover"
              />
            </div>
            <h1 className="mb-0.5 text-title font-semibold text-foreground">
              GitHub Stars Manager
            </h1>{' '}
            {/* i18n-allow-literal */}
            <p className="text-label text-secondary">
              {t('loginScreen.ai-powered-repository-management')}
            </p>
          </div>

          <Card className="relative overflow-hidden rounded-xl border-0 bg-paper p-0 shadow-elev-2">
            <div className="relative flex flex-col justify-center overflow-hidden px-6 py-7 sm:px-7">
              <LoginCardPattern />
              <div className="relative">
                <div className="mb-5 text-center">
                  <div className="mx-auto mb-3 flex size-9 items-center justify-center rounded-md bg-fill-hover text-foreground">
                    {loginMode === 'github' ? (
                      <Github className="size-4" />
                    ) : (
                      <Database className="size-4" />
                    )}
                  </div>
                  <h2 className="mb-1 text-label-lg font-semibold text-foreground">
                    {loginMode === 'github'
                      ? t('loginScreen.connect-with-github')
                      : backendStep === 'credentials'
                        ? t('loginScreen.connect-to-your-backend')
                        : t('loginScreen.set-up-github-access-token')}
                  </h2>
                  <p className="text-label text-secondary">
                    {loginMode === 'github'
                      ? t('loginScreen.enter-your-github-personal-access-token-to-get-s')
                      : backendStep === 'credentials'
                        ? t('loginScreen.enter-the-backend-url-and-api-key-to-restore-you')
                        : tokenSetupReason === 'invalid'
                          ? t('loginScreen.the-github-token-stored-on-the-backend-is-not-wo')
                          : t('loginScreen.no-token-is-configured-on-this-backend-complete')}
                  </p>
                </div>

                {cachedRepoCount > 0 && (
                  <div className="mb-4 rounded-md bg-success-tint px-3 py-2.5 text-foreground">
                    <div className="flex items-center gap-2">
                      <span className="size-1.5 shrink-0 rounded-full bg-status-green" />
                      <span className="text-label-sm font-medium text-status-green">
                        {t('loginScreen.cachedrepocount-repositories-cached', {
                          cachedRepoCount: cachedRepoCount,
                        })}
                      </span>
                    </div>
                    {cachedLastSyncDate && (
                      <p className="mt-1 pl-3.5 text-caption text-tertiary tabular-nums">
                        {t('loginScreen.last-sync')}{' '}
                        {formatDate(cachedLastSyncDate, language, {
                          dateStyle: 'medium',
                          timeStyle: 'short',
                        })}
                      </p>
                    )}
                  </div>
                )}

                <div className="space-y-3.5">
                  {loginMode === 'backend' && backendStep === 'credentials' && (
                    <div className="space-y-1.5">
                      <Label
                        htmlFor="backend-url"
                        className="text-label font-medium text-foreground"
                      >
                        {t('loginScreen.backend-url')}
                      </Label>
                      <div className="relative">
                        <Link className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-tertiary" />
                        <Input
                          id="backend-url"
                          type="url"
                          autoComplete="url"
                          placeholder="https://example.com"
                          value={backendUrl}
                          onChange={(e) => {
                            setBackendUrl(e.target.value);
                            setError('');
                          }}
                          onKeyDown={handleKeyPress}
                          disabled={isBusy}
                          className="pl-8"
                        />
                      </div>
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <Label
                        htmlFor={
                          loginMode === 'github'
                            ? 'github-token'
                            : backendStep === 'credentials'
                              ? 'backend-api-key'
                              : 'backend-github-token'
                        }
                        className="text-label font-medium text-foreground"
                      >
                        {loginMode === 'github' || backendStep === 'githubToken'
                          ? t('loginScreen.github-personal-access-token')
                          : t('loginScreen.api-key')}
                      </Label>
                      {showsTokenPermissions && (
                        <a
                          href={CLASSIC_TOKEN_URL}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="shrink-0 text-caption font-medium text-accent-text transition-colors hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 rounded-xs"
                        >
                          {t('loginScreen.create-token-on-github')}
                        </a>
                      )}
                    </div>
                    <PasswordInput
                      id={
                        loginMode === 'github'
                          ? 'github-token'
                          : backendStep === 'credentials'
                            ? 'backend-api-key'
                            : 'backend-github-token'
                      }
                      leadingIcon={<Key className="size-4" aria-hidden="true" />}
                      visible={showCredential}
                      onVisibleChange={setShowCredential}
                      showLabel={t('loginScreen.show-credential')}
                      hideLabel={t('loginScreen.hide-credential')}
                      autoComplete="current-password"
                      placeholder={
                        loginMode === 'github' || backendStep === 'githubToken'
                          ? 'ghp_xxxxxxxxxxxxxxxxxxxx'
                          : t('loginScreen.enter-backend-api-secret')
                      }
                      value={
                        loginMode === 'github'
                          ? token
                          : backendStep === 'credentials'
                            ? backendApiKey
                            : backendGithubToken
                      }
                      onChange={(e) => {
                        if (loginMode === 'github') {
                          setToken(e.target.value);
                          setPendingAuth(null);
                        } else if (backendStep === 'githubToken') {
                          setBackendGithubToken(e.target.value);
                        } else {
                          setBackendApiKey(e.target.value);
                        }
                        setError('');
                      }}
                      onKeyDown={handleKeyPress}
                      disabled={isBusy}
                    />
                  </div>

                  {loginMode === 'github' && (
                    <div className="space-y-1.5">
                      <span className="block text-label font-medium text-foreground">
                        {t('loginScreen.initial-sync-scope')}
                      </span>
                      <div
                        role="radiogroup"
                        aria-label={t('loginScreen.initial-sync-scope')}
                        className="grid grid-cols-2 gap-1 rounded-lg border border-subtle bg-sunken p-1"
                      >
                        <button
                          type="button"
                          role="radio"
                          aria-checked={activeSyncMode === 'stars'}
                          onClick={() => setSyncMode?.('stars')}
                          disabled={isBusy}
                          className={cn(
                            'rounded-md px-3 py-1.5 text-label-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50',
                            activeSyncMode === 'stars'
                              ? 'bg-floating text-foreground shadow-elev-1'
                              : 'text-secondary hover:text-foreground',
                          )}
                        >
                          {t('loginScreen.initial-sync-scope-stars-only')}
                        </button>
                        <button
                          type="button"
                          role="radio"
                          aria-checked={activeSyncMode === 'stars-and-lists'}
                          onClick={() => setSyncMode?.('stars-and-lists')}
                          disabled={isBusy}
                          className={cn(
                            'rounded-md px-3 py-1.5 text-label-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50',
                            activeSyncMode === 'stars-and-lists'
                              ? 'bg-floating text-foreground shadow-elev-1'
                              : 'text-secondary hover:text-foreground',
                          )}
                        >
                          {t('loginScreen.initial-sync-scope-stars-and-lists')}
                        </button>
                      </div>
                      <p className="text-caption text-tertiary">
                        {t('loginScreen.initial-sync-scope-hint')}
                      </p>
                    </div>
                  )}

                  {pendingAuth && loginMode === 'github' && (
                    <div
                      role="alert"
                      className="rounded-lg border border-warning/25 bg-warning-tint px-3 py-2.5 text-foreground"
                    >
                      <div className="flex items-start gap-2">
                        <TriangleAlert
                          className="mt-0.5 size-4 shrink-0 text-warning"
                          aria-hidden
                        />
                        <div className="min-w-0 flex-1">
                          <p className="text-label-sm leading-snug text-foreground">
                            {t('loginScreen.signed-in-but-failed-to-save-github-token-to-bac')}
                          </p>
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => void handleRetrySync()}
                              disabled={isBusy}
                              className="border border-warning/35 bg-warning-tint text-warning hover:bg-warning/20"
                            >
                              {isRetryingSync && (
                                <LoaderCircle className="size-3.5 animate-spin" aria-hidden />
                              )}
                              <span>{t('loginScreen.retry-sync')}</span>
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={handleContinueLocally}
                              disabled={isBusy}
                              className="border border-subtle bg-raised/80 text-secondary hover:bg-fill-hover hover:text-foreground"
                            >
                              {t('loginScreen.continue-locally')}
                            </Button>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {error && (
                    <div
                      role="alert"
                      className="flex items-center gap-2 rounded-md bg-destructive-tint px-3 py-2.5 text-destructive"
                    >
                      <CircleAlert className="size-4 shrink-0" />
                      <p className="text-label-sm">{error}</p>
                    </div>
                  )}

                  <Button
                    type="button"
                    variant="primary"
                    size="lg"
                    onClick={
                      loginMode === 'github'
                        ? handleConnect
                        : backendStep === 'credentials'
                          ? handleBackendConnect
                          : handleBackendTokenSetup
                    }
                    disabled={
                      isBusy ||
                      !(
                        loginMode === 'github'
                          ? token
                          : backendStep === 'credentials'
                            ? backendApiKey
                            : backendGithubToken
                      ).trim() ||
                      (loginMode === 'backend' &&
                        backendStep === 'credentials' &&
                        !backendUrl.trim())
                    }
                    className="w-full"
                  >
                    {isLoading ? (
                      <>
                        <LoaderCircle className="animate-spin" />
                        <span>{t('loginScreen.connecting')}</span>
                      </>
                    ) : (
                      <>
                        <span>
                          {loginMode === 'github'
                            ? t('loginScreen.connect-to-github')
                            : backendStep === 'credentials'
                              ? t('loginScreen.connect-and-restore-data')
                              : t('loginScreen.save-and-continue')}
                        </span>
                        <ArrowRight className="size-4" />
                      </>
                    )}
                  </Button>
                </div>

                <Button
                  type="button"
                  variant="ghost"
                  className="mt-3 w-full text-secondary hover:text-foreground"
                  onClick={() => switchLoginMode(loginMode === 'github' ? 'backend' : 'github')}
                  disabled={isBusy}
                >
                  {loginMode === 'github' ? (
                    <>
                      <span>{t('loginScreen.already-have-backend-data')}</span>
                      <ArrowRight className="size-4" />
                    </>
                  ) : (
                    <>
                      <ArrowLeft className="size-4" />
                      <span>{t('loginScreen.sign-in-with-github-token')}</span>
                    </>
                  )}
                </Button>
                {showsTokenPermissions && (
                  <div className="mt-5 border-t border-subtle pt-4">
                    <button
                      type="button"
                      aria-expanded={showPermissionsDisclosure}
                      aria-controls={permissionsDisclosureId}
                      onClick={() => setShowPermissionsDisclosure((prev) => !prev)}
                      className="flex w-full items-center justify-between gap-2 rounded-sm text-left text-label-sm text-secondary transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                    >
                      <span>{t('loginScreen.token-permissions-disclosure-label')}</span>
                      <ChevronDown
                        className={cn(
                          'size-4 shrink-0 text-tertiary transition-transform duration-200',
                          showPermissionsDisclosure && 'rotate-180',
                        )}
                        aria-hidden
                      />
                    </button>

                    {showPermissionsDisclosure && (
                      <div
                        id={permissionsDisclosureId}
                        className="mt-3 rounded-lg border border-subtle bg-raised/60 p-3.5"
                      >
                        <GitHubTokenPermissions heading={false} />
                      </div>
                    )}

                    <div className="mt-2.5 flex items-center gap-1.5 text-caption text-tertiary">
                      <ShieldCheck className="size-3.5 shrink-0 text-status-green" aria-hidden />
                      <span>{t('loginScreen.local-storage-short')}</span>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </Card>
        </main>
      </div>

      <ConfirmDialog
        isOpen={conflictDialogOpen}
        title={t('loginScreen.local-data-conflict')}
        message={t('loginScreen.this-account-already-has-cached-repository-data')}
        confirmText={t('loginScreen.use-backend-data')}
        secondaryAction={{
          label: t('loginScreen.keep-local-and-sign-in'),
          onClick: handleConflictKeepLocal,
        }}
        cancelText={t('loginScreen.cancel')}
        onConfirm={handleConflictConfirm}
        onCancel={handleConflictCancel}
        type="warning"
      />
    </div>
  );
};

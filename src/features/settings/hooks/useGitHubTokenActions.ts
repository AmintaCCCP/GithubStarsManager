import { useT } from '../../../i18n/useT';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { GITHUB_TOKEN_INVALID_ERROR } from '../../../services/githubApi';
import { createGitHubApiService } from '../../../services/githubApiFactory';
import { backend } from '../../../services/backendAdapter';
import { useAppStore } from '../../../store/useAppStore';
import { useDialog } from '../../../hooks/useDialog';
import { githubStatusStore } from '../../../hooks/githubStatusStore';

export type GitHubTokenField = 'token';
export type GitHubTokenFieldErrors = Partial<Record<GitHubTokenField, string>>;
export type GitHubTokenUpdateResult =
  { ok: true } | { ok: false; fieldErrors?: GitHubTokenFieldErrors };

export interface GitHubTokenActions {
  tokenInput: string;
  isSaving: boolean;
  setTokenInput: (value: string) => void;
  updateToken: () => Promise<GitHubTokenUpdateResult>;
}

export const useGitHubTokenActions = (): GitHubTokenActions => {
  const t = useT('settings');
  const { user, githubToken, setUser, setGitHubToken } = useAppStore(
    useShallow((state) => ({
      user: state.user,
      githubToken: state.githubToken,
      setUser: state.setUser,
      setGitHubToken: state.setGitHubToken,
    })),
  );
  const { toast } = useDialog();
  const storedToken = (githubToken ?? '').trim();
  const [tokenInput, setTokenInput] = useState(storedToken);
  const prevStoredTokenRef = useRef(storedToken);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (prevStoredTokenRef.current !== storedToken) {
      const previousStored = prevStoredTokenRef.current;
      prevStoredTokenRef.current = storedToken;
      setTokenInput((current) => {
        const trimmedCurrent = current.trim();
        return trimmedCurrent === previousStored || trimmedCurrent === '' ? storedToken : current;
      });
    }
  }, [storedToken]);

  const updateToken = useCallback(async (): Promise<GitHubTokenUpdateResult> => {
    const token = tokenInput.trim();
    if (!token) {
      return {
        ok: false,
        fieldErrors: {
          token: t('useGitHubTokenActions.please-enter-a-valid-github-access-token'),
        },
      };
    }

    setIsSaving(true);
    try {
      // 直连校验新 token：代理会用后端库里存的旧 token，导致无效的新令牌被放行。
      const nextUser = await createGitHubApiService(token, {
        direct: true,
        reportAuthStatus: false,
      }).getCurrentUser();
      if (user && nextUser.id !== user.id) {
        return {
          ok: false,
          fieldErrors: {
            token: t('useGitHubTokenActions.this-token-belongs-to-v1-but-you-are-signed-in-a', {
              v1: nextUser.login,
              v2: user.login,
            }),
          },
        };
      }

      // When a backend is available, sync the token there FIRST. Committing
      // local credentials before the backend write would leave them out of
      // sync if the backend call fails (the local session uses the new token
      // while the backend still stores the old one).
      if (backend.isAvailable) {
        try {
          await backend.syncSettings({ github_token: token });
        } catch (error) {
          console.warn('Failed to save GitHub token to backend:', error);
          toast(
            t('useGitHubTokenActions.failed-to-save-the-new-token-to-the-backend-loca'),
            'error',
          );
          setTokenInput(storedToken);
          return { ok: false };
        }
      }
      setGitHubToken(token);
      setUser(nextUser);
      githubStatusStore.clearTokenExpired();
      prevStoredTokenRef.current = token;
      setTokenInput(token);
      toast(t('useGitHubTokenActions.github-token-updated'), 'success');
      return { ok: true };
    } catch (error) {
      const message =
        error instanceof Error && error.message === GITHUB_TOKEN_INVALID_ERROR
          ? t('useGitHubTokenActions.github-token-has-expired-or-is-invalid')
          : error instanceof Error
            ? error.message
            : t('useGitHubTokenActions.update-failed-please-try-again');
      toast(message, 'error');
      return { ok: false };
    } finally {
      setIsSaving(false);
    }
  }, [setGitHubToken, setUser, storedToken, t, toast, tokenInput, user]);

  return { tokenInput, isSaving, setTokenInput, updateToken };
};

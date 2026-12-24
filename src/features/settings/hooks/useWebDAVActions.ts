import { useT } from '../../../i18n/useT';
import { useUserFacingError } from '../../../utils/userFacingError';
import { useCallback, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { WebDAVConfig } from '../../../types';
import { useAppStore } from '../../../store/useAppStore';
import { useDialog } from '../../../hooks/useDialog';
import { WebDAVService } from '../../../services/webdavService';
import { ACTIVE_PROFILE_ID, findConflictingWebdavProfile } from '../../../services/profileStorage';

export type WebDAVForm = Pick<
  WebDAVConfig,
  'name' | 'url' | 'username' | 'password' | 'path' | 'customUserAgent'
>;
export type WebDAVField = keyof WebDAVForm;
export type WebDAVFieldErrors = Partial<Record<WebDAVField, string>>;
export type WebDAVSaveResult = { ok: true } | { ok: false; fieldErrors: WebDAVFieldErrors };

export interface WebDAVActions {
  testingId: string | null;
  save: (form: WebDAVForm, editingId: string | null) => WebDAVSaveResult;
  test: (config: WebDAVConfig) => Promise<void>;
}

/** Keeps WebDAV validation and remote connection work outside the settings view. */
export const useWebDAVActions = (): WebDAVActions => {
  const t = useT('settings');
  const resolveError = useUserFacingError();
  const { user, webdavConfigs, addWebDAVConfig, updateWebDAVConfig } = useAppStore(
    useShallow((state) => ({
      user: state.user,
      webdavConfigs: state.webdavConfigs,
      addWebDAVConfig: state.addWebDAVConfig,
      updateWebDAVConfig: state.updateWebDAVConfig,
    })),
  );
  const { toast } = useDialog();
  const [testingId, setTestingId] = useState<string | null>(null);

  const save = useCallback(
    (form: WebDAVForm, editingId: string | null): WebDAVSaveResult => {
      const errors = WebDAVService.validateConfig(form);
      if (errors.length > 0) {
        const fieldErrors: WebDAVFieldErrors = {};
        for (const error of errors) {
          if (error === 'WebDAV URL是必需的') {
            fieldErrors.url = t('useWebDAVActions.webdav-url-is-required');
          } else if (error === 'WebDAV URL必须以 http:// 或 https:// 开头') {
            fieldErrors.url = t('useWebDAVActions.webdav-url-must-start-with-http-or-https');
          } else if (error === '用户名是必需的') {
            fieldErrors.username = t('useWebDAVActions.username-is-required');
          } else if (error === '密码是必需的') {
            fieldErrors.password = t('useWebDAVActions.password-is-required');
          } else if (error === '路径是必需的') {
            fieldErrors.path = t('useWebDAVActions.path-is-required');
          } else if (error === '路径必须以 / 开头') {
            fieldErrors.path = t('useWebDAVActions.path-must-start-with');
          } else if (error === '自定义 User-Agent 只能包含拉丁字符（Latin-1）') {
            fieldErrors.customUserAgent = t('useWebDAVActions.custom-user-agent-invalid-chars');
          } else if (!fieldErrors.url) {
            fieldErrors.url = error;
          }
        }
        return { ok: false, fieldErrors };
      }

      const conflict = findConflictingWebdavProfile(form.url, form.path);
      if (conflict) {
        const normalizedBase = form.path.replace(/\/+$/, '');
        const accountSuffix = user?.login || ACTIVE_PROFILE_ID;
        const suggestedPath = `${normalizedBase}/account_${accountSuffix}/`;
        return {
          ok: false,
          fieldErrors: {
            path: t('useWebDAVActions.webdav-target-conflict', {
              account: conflict.login || conflict.id,
              suggestedPath,
            }),
          },
        };
      }

      const existingConfig = editingId
        ? webdavConfigs.find((config) => config.id === editingId)
        : undefined;
      const config: WebDAVConfig = {
        id: editingId || Date.now().toString(),
        name: form.name,
        url: form.url.replace(/\/$/, ''),
        username: form.username,
        password: form.password,
        path: form.path,
        customUserAgent: form.customUserAgent?.trim() || undefined,
        isActive: existingConfig?.isActive ?? false,
      };

      if (editingId) {
        updateWebDAVConfig(editingId, config);
      } else {
        addWebDAVConfig(config);
      }
      return { ok: true };
    },
    [addWebDAVConfig, t, updateWebDAVConfig, user?.login, webdavConfigs],
  );

  const test = useCallback(
    async (config: WebDAVConfig) => {
      setTestingId(config.id);
      try {
        const isConnected = await new WebDAVService(config).testConnection();
        toast(
          isConnected
            ? t('useWebDAVActions.webdav-connection-successful')
            : t('useWebDAVActions.webdav-connection-failed-please-check-configurat'),
          isConnected ? 'success' : 'error',
        );
      } catch (error) {
        console.error('WebDAV test failed:', error);
        toast(`${t('useWebDAVActions.webdav-test-failed')}: ${resolveError(error)}`, 'error');
      } finally {
        setTestingId(null);
      }
    },
    [resolveError, t, toast],
  );

  return { testingId, save, test };
};

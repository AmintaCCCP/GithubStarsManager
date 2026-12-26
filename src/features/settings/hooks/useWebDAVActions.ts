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
  testingForm: boolean;
  save: (form: WebDAVForm, editingId: string | null) => WebDAVSaveResult;
  test: (config: WebDAVConfig) => Promise<void>;
  testDraft: (form: WebDAVForm) => Promise<WebDAVSaveResult>;
}

/** Keeps WebDAV validation and remote connection work outside the settings view. */
export const useWebDAVActions = (): WebDAVActions => {
  const t = useT('settings');
  const resolveError = useUserFacingError();
  const {
    user,
    webdavConfigs,
    activeWebDAVConfig,
    addWebDAVConfig,
    updateWebDAVConfig,
    setActiveWebDAVConfig,
  } = useAppStore(
    useShallow((state) => ({
      user: state.user,
      webdavConfigs: state.webdavConfigs,
      activeWebDAVConfig: state.activeWebDAVConfig,
      addWebDAVConfig: state.addWebDAVConfig,
      updateWebDAVConfig: state.updateWebDAVConfig,
      setActiveWebDAVConfig: state.setActiveWebDAVConfig,
    })),
  );
  const { toast } = useDialog();
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testingForm, setTestingForm] = useState(false);

  const mapValidationErrors = useCallback(
    (errors: string[]): WebDAVFieldErrors => {
      const fieldErrors: WebDAVFieldErrors = {};
      for (const error of errors) {
        if (error === '配置名称是必需的') {
          fieldErrors.name = t('useWebDAVActions.name-is-required');
        } else if (error === 'WebDAV URL是必需的') {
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
      return fieldErrors;
    },
    [t],
  );

  const save = useCallback(
    (form: WebDAVForm, editingId: string | null): WebDAVSaveResult => {
      const errors = WebDAVService.validateConfig(form);
      if (errors.length > 0) {
        return { ok: false, fieldErrors: mapValidationErrors(errors) };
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
      const shouldAutoActivate = !editingId && !activeWebDAVConfig && webdavConfigs.length === 0;
      const config: WebDAVConfig = {
        id: editingId || Date.now().toString(),
        name: form.name.trim(),
        url: form.url.replace(/\/$/, ''),
        username: form.username,
        password: form.password,
        path: form.path,
        customUserAgent: form.customUserAgent?.trim() || undefined,
        isActive: existingConfig?.isActive ?? shouldAutoActivate,
      };

      if (editingId) {
        updateWebDAVConfig(editingId, config);
      } else {
        addWebDAVConfig(config);
        if (shouldAutoActivate) {
          setActiveWebDAVConfig(config.id);
        }
      }
      return { ok: true };
    },
    [
      activeWebDAVConfig,
      addWebDAVConfig,
      mapValidationErrors,
      setActiveWebDAVConfig,
      t,
      updateWebDAVConfig,
      user?.login,
      webdavConfigs,
    ],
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

  const testDraft = useCallback(
    async (form: WebDAVForm): Promise<WebDAVSaveResult> => {
      const errors = WebDAVService.validateConfig(form, { requireName: false });
      if (errors.length > 0) {
        return { ok: false, fieldErrors: mapValidationErrors(errors) };
      }

      const draftConfig: WebDAVConfig = {
        id: 'draft',
        name: form.name.trim(),
        url: form.url.replace(/\/$/, ''),
        username: form.username,
        password: form.password,
        path: form.path,
        customUserAgent: form.customUserAgent?.trim() || undefined,
        isActive: false,
      };

      setTestingForm(true);
      try {
        const isConnected = await new WebDAVService(draftConfig).testConnection();
        toast(
          isConnected
            ? t('useWebDAVActions.webdav-connection-successful')
            : t('useWebDAVActions.webdav-connection-failed-please-check-configurat'),
          isConnected ? 'success' : 'error',
        );
        return isConnected ? { ok: true } : { ok: false, fieldErrors: {} };
      } catch (error) {
        console.error('WebDAV draft test failed:', error);
        toast(`${t('useWebDAVActions.webdav-test-failed')}: ${resolveError(error)}`, 'error');
        return { ok: false, fieldErrors: {} };
      } finally {
        setTestingForm(false);
      }
    },
    [mapValidationErrors, resolveError, t, toast],
  );

  return { testingId, testingForm, save, test, testDraft };
};

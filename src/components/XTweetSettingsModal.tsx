import { useT } from '../i18n/useT';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { FormField } from './ui/form-field';
import React, { useState, useEffect } from 'react';
import { Cookie, Eye, EyeOff, KeyRound, PlugZap, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { Modal } from './Modal';
import { SocialFollowListCard } from './SocialFollowListCard';
import { useDialog } from '../hooks/useDialog';
import { useFormValidation } from '../hooks/useFormValidation';
import { useXTweetProbe } from '../features/discovery/hooks/useXTweetProbe';
import { normalizeXTweetAuth, normalizeXTweetHandleInput } from '../utils/xTweetFollows';
import { saveEncryptedXAuthViaDesktop, isElectron } from '../services/electronProxy';
import { logger } from '../services/logger';

interface XTweetSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

/**
 * X 推文频道的配置弹窗：关注博主列表（可增删）、可选登录鉴权 Cookie
 * 与真实"测试连接"。数据由应用内置抓取器直连 x.com 获取（桌面版走主进程、
 * 网页端走服务端），无需用户配置任何第三方实例。
 */
export const XTweetSettingsModal: React.FC<XTweetSettingsModalProps> = ({ isOpen, onClose }) => {
  const xTweetFollows = useAppStore((state) => state.xTweetFollows);
  const xTweetAuth = useAppStore((state) => state.xTweetAuth);
  const addXTweetFollow = useAppStore((state) => state.addXTweetFollow);
  const removeXTweetFollow = useAppStore((state) => state.removeXTweetFollow);
  const setXTweetAuth = useAppStore((state) => state.setXTweetAuth);
  const clearXTweetAuth = useAppStore((state) => state.clearXTweetAuth);
  const { toast, confirm } = useDialog();
  const probeState = useXTweetProbe();

  const t = useT('plugins');
  const [authTokenInput, setAuthTokenInput] = useState('');
  const [ct0Input, setCt0Input] = useState('');
  const [showAuthToken, setShowAuthToken] = useState(false);
  const [showCt0, setShowCt0] = useState(false);
  const validation = useFormValidation<'authToken' | 'ct0'>();
  const { clearAllErrors } = validation;

  useEffect(() => {
    if (isOpen) {
      clearAllErrors();
      setAuthTokenInput(xTweetAuth?.authToken || '');
      setCt0Input(xTweetAuth?.ct0 || '');
    }
  }, [clearAllErrors, isOpen, xTweetAuth]);

  const handleSaveAuth = async () => {
    const sanitized = normalizeXTweetAuth({ authToken: authTokenInput, ct0: ct0Input });
    if (!sanitized) {
      const errorMessage = t(
        'xTweetSettingsModal.both-auth-token-and-ct0-must-contain-valid-value',
      );
      const authTokenValid = Boolean(
        normalizeXTweetAuth({ authToken: authTokenInput, ct0: 'placeholder' }),
      );
      const ct0Valid = Boolean(normalizeXTweetAuth({ authToken: 'placeholder', ct0: ct0Input }));
      const fieldErrors: Partial<Record<'authToken' | 'ct0', string>> = {};
      if (!authTokenValid) fieldErrors.authToken = errorMessage;
      if (!ct0Valid) fieldErrors.ct0 = errorMessage;
      if (!fieldErrors.authToken && !fieldErrors.ct0) {
        fieldErrors.authToken = errorMessage;
        fieldErrors.ct0 = errorMessage;
      }
      validation.setFieldErrors(fieldErrors, { fieldOrder: ['authToken', 'ct0'] });
      return;
    }
    validation.clearAllErrors();
    // Eagerly update in-memory state so UI reacts immediately
    setXTweetAuth(sanitized);
    setAuthTokenInput(sanitized.authToken);
    setCt0Input(sanitized.ct0);

    // Verify the disk write actually succeeded (desktop only)
    if (isElectron()) {
      try {
        await saveEncryptedXAuthViaDesktop(sanitized);
        toast(t('xTweetSettingsModal.auth-cookies-saved-refreshes-now-use-the-graphql'), 'success');
      } catch (err: unknown) {
        logger.errorFromError(
          'xAuth',
          'Disk persistence of X auth failed after setXTweetAuth',
          err,
        );
        toast(t('xTweetSettingsModal.auth-cookies-applied-but-failed-to-persist-to-di'), 'warning');
      }
    } else {
      toast(t('xTweetSettingsModal.auth-cookies-saved-current-session-only'), 'success');
    }
  };

  const handleClearAuth = async () => {
    const confirmed = await confirm(
      t('xTweetSettingsModal.clear-cookies-title'),
      t('xTweetSettingsModal.clear-cookies-desc'),
      { type: 'danger', confirmText: t('xTweetSettingsModal.clear-cookies-confirm') },
    );
    if (!confirmed) return;
    clearXTweetAuth();
    validation.clearAllErrors();
    setAuthTokenInput('');
    setCt0Input('');
    toast(t('xTweetSettingsModal.auth-cookies-cleared-back-to-the-signed-out-mode'), 'info');
  };

  const isAuthDirty =
    authTokenInput.trim() !== (xTweetAuth?.authToken || '') ||
    ct0Input.trim() !== (xTweetAuth?.ct0 || '');

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={t('xTweetSettingsModal.x-tweets-channel-settings')}
      maxWidth="max-w-2xl"
      hasUnsavedChanges={isAuthDirty}
      scrollable
      footer={({ requestClose }) => (
        <div className="flex justify-end">
          <Button type="button" variant="primary" onClick={requestClose}>
            {t('xTweetSettingsModal.done')}
          </Button>
        </div>
      )}
    >
      <div className="space-y-4">
        <div className="rounded-md border border-subtle bg-sunken px-3.5 py-2.5 text-label text-secondary">
          {t('xTweetSettingsModal.refreshing-incrementally-pulls-the-latest-tweets')}
        </div>

        <SocialFollowListCard
          items={xTweetFollows.map((follow) => follow.handle)}
          normalizeInput={normalizeXTweetHandleInput}
          onAdd={addXTweetFollow}
          onRemove={removeXTweetFollow}
          profileUrlPrefix="https://x.com/"
          placeholder="@geekbb / geekbb / https://x.com/geekbb"
          probeState={probeState}
          labels={{
            title: t('xTweetSettingsModal.follow-list'),
            description: t('xTweetSettingsModal.accepts-handle-handle-or-an-x-com-profile-url-ti'),
            invalidAdd: t('xTweetSettingsModal.enter-a-valid-x-handle-e-g-geekbb-or-a-profile-u'),
            duplicate: t('xTweetSettingsModal.this-account-is-already-in-the-list'),
            added: t('xTweetSettingsModal.account-added-to-the-follow-list'),
            unfollowed: (handle) => t('xTweetSettingsModal.unfollowed-v1', { v1: handle }),
            invalidProbe: t('xTweetSettingsModal.enter-a-valid-x-handle'),
            emptyProbe: t('xTweetSettingsModal.fill-in-or-add-an-account-to-test-first'),
            probeTitle: t('xTweetSettingsModal.fetch-a-profile-once-to-verify-the-pipeline'),
            probing: t('xTweetSettingsModal.testing'),
            testConnection: t('xTweetSettingsModal.test-connection'),
            inputAriaLabel: t('xTweetSettingsModal.x-handle'),
            addButton: t('xTweetSettingsModal.add'),
            emptyState: t('xTweetSettingsModal.no-followed-accounts-yet'),
            unfollowTitle: t('xTweetSettingsModal.unfollow'),
            unfollowAriaLabel: (handle) => t('xTweetSettingsModal.unfollow-v1', { v1: handle }),
          }}
        />

        <div className="rounded-lg bg-raised p-4 shadow-elev-1">
          <div className="mb-3 flex items-start gap-2.5">
            <KeyRound className="mt-0.5 size-4 shrink-0 text-tertiary" />
            <div className="flex-1">
              <h4 className="text-label font-semibold text-foreground">
                {t('xTweetSettingsModal.auth-cookies-optional')}
              </h4>
              <p className="mt-0.5 text-label-sm text-secondary">
                {t('xTweetSettingsModal.once-set-fetching-switches-to-the-signed-in-grap')}
              </p>
            </div>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <FormField id="xtweet-auth-token" error={validation.errors.authToken}>
              {(fieldProps) => (
                <div className="relative">
                  <Input
                    {...fieldProps}
                    ref={validation.registerField('authToken')}
                    type={showAuthToken ? 'text' : 'password'}
                    aria-label={t('xTweetSettingsModal.auth-token')}
                    value={authTokenInput}
                    onChange={(event) => {
                      validation.clearError('authToken');
                      setAuthTokenInput(event.target.value);
                    }}
                    placeholder="auth_token"
                    autoComplete="off"
                    className="w-full pr-9 font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowAuthToken((prev) => !prev)}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 inline-grid size-control-sm place-items-center rounded-sm text-tertiary hover:bg-fill-hover hover:text-foreground transition-colors"
                    aria-label={
                      showAuthToken
                        ? t('xTweetSettingsModal.hide-auth-token')
                        : t('xTweetSettingsModal.show-auth-token')
                    }
                  >
                    {showAuthToken ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                  </button>
                </div>
              )}
            </FormField>
            <FormField id="xtweet-ct0" error={validation.errors.ct0}>
              {(fieldProps) => (
                <div className="relative">
                  <Input
                    {...fieldProps}
                    ref={validation.registerField('ct0')}
                    type={showCt0 ? 'text' : 'password'}
                    aria-label={t('xTweetSettingsModal.ct0')}
                    value={ct0Input}
                    onChange={(event) => {
                      validation.clearError('ct0');
                      setCt0Input(event.target.value);
                    }}
                    placeholder="ct0"
                    autoComplete="off"
                    className="w-full pr-9 font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCt0((prev) => !prev)}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 inline-grid size-control-sm place-items-center rounded-sm text-tertiary hover:bg-fill-hover hover:text-foreground transition-colors"
                    aria-label={
                      showCt0
                        ? t('xTweetSettingsModal.hide-ct0')
                        : t('xTweetSettingsModal.show-ct0')
                    }
                  >
                    {showCt0 ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                  </button>
                </div>
              )}
            </FormField>
          </div>
          <div className="mt-2.5 flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1.5 text-label-sm text-tertiary">
              <Cookie className="size-3.5 shrink-0" />
              {xTweetAuth
                ? t('xTweetSettingsModal.authenticated-fetching-is-on')
                : t('xTweetSettingsModal.signed-out-fetching-mode')}
            </span>
            <div className="flex shrink-0 items-center gap-2">
              {xTweetAuth && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    void handleClearAuth();
                  }}
                  className="gap-1.5 text-tertiary hover:bg-destructive-tint hover:text-destructive"
                >
                  <X className="size-3.5" />
                  {t('xTweetSettingsModal.clear')}
                </Button>
              )}
              <Button
                type="button"
                variant="secondary"
                onClick={handleSaveAuth}
                disabled={xTweetAuth !== null && !isAuthDirty}
                className="gap-1.5"
              >
                <PlugZap className="size-3.5" />
                {xTweetAuth
                  ? isAuthDirty
                    ? t('xTweetSettingsModal.update-auth')
                    : t('xTweetSettingsModal.saved')
                  : t('xTweetSettingsModal.save-auth')}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
};

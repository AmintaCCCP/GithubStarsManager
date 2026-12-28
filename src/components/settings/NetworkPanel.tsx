import { TranslateFn } from '../../i18n/useT';
import { Input } from '../ui/input';
import { PasswordInput } from '../ui/password-input';
import { FormField } from '../ui/form-field';
import { Button } from '../ui/button';
import { RadioGroup, RadioGroupItem } from '../ui/radio-group';
import { Switch } from '../ui/switch';
import { NumberInput } from '../ui/NumberInput';
import React, { useEffect, useState } from 'react';
import {
  Wifi,
  Download,
  FolderOpen,
  RotateCcw,
  LoaderCircle,
  CircleCheck,
  CircleX,
  Plug,
} from 'lucide-react';
import type { ProxyType } from '../../types';
import {
  useNetworkActions,
  type NetworkFormField,
} from '../../features/settings/hooks/useNetworkActions';
import { formatRpcDownloadError } from '../../utils/rpcDownloadError';
import { useFormValidation } from '../../hooks/useFormValidation';
import { cn } from '../../lib/utils';
import {
  SettingsCard,
  SettingsDivider,
  SettingsNotice,
  SettingsPageStack,
  SettingsRow,
  SettingsSection,
} from './SettingsPrimitives';
import { useSettingsDirtyGuard } from './SettingsDirtyContext';

interface NetworkPanelProps {
  t: TranslateFn;
}

export const NetworkPanel: React.FC<NetworkPanelProps> = ({ t }) => {
  const {
    canUseProxy,
    canConfigureDownloadDir,
    downloadDirInfo,
    isUpdatingDownloadDir,
    downloadDirError,
    form,
    rpcForm,
    testing,
    saving,
    isProxyToggling,
    testResult,
    rpcTesting,
    rpcSaving,
    isRpcToggling,
    rpcTestResult,
    hasStoredSecret,
    hasProxyChanges: hasChanges,
    hasRpcChanges: rpcHasChanges,
    setForm,
    setRpcForm,
    clearStoredSecret,
    resetDrafts,
    validateProxy,
    validateRpc,
    saveProxy,
    testProxy: handleTest,
    toggleProxy: handleProxyToggle,
    saveRpc,
    testRpc: handleRpcTest,
    toggleRpc: handleRpcToggle,
    selectDownloadDir,
    resetDownloadDir,
  } = useNetworkActions();
  const [showAuth, setShowAuth] = useState(false);
  const validation = useFormValidation<NetworkFormField>();

  const handleSave = async (): Promise<boolean> => {
    const errors = validateProxy();
    if (Object.keys(errors).length > 0) {
      validation.setFieldErrors(errors, { fieldOrder: ['proxyHost', 'proxyPort'] });
      return false;
    }
    validation.clearError('proxyHost');
    validation.clearError('proxyPort');
    return saveProxy();
  };

  const handleRpcSave = async (): Promise<boolean> => {
    const errors = validateRpc();
    if (Object.keys(errors).length > 0) {
      validation.setFieldErrors(errors, { fieldOrder: ['rpcHost', 'rpcPort'] });
      return false;
    }
    validation.clearError('rpcHost');
    validation.clearError('rpcPort');
    return saveRpc();
  };

  const isDirty = (canUseProxy && hasChanges) || rpcHasChanges;

  useSettingsDirtyGuard({
    isDirty,
    onSave: async () => {
      if (canUseProxy && hasChanges) {
        const proxySaved = await handleSave();
        if (!proxySaved) return false;
      }
      if (rpcHasChanges) {
        const rpcSaved = await handleRpcSave();
        if (!rpcSaved) return false;
      }
      return true;
    },
    onDiscard: () => {
      resetDrafts();
      validation.clearAllErrors();
    },
  });

  useEffect(() => {
    if (form.username || form.password) setShowAuth(true);
  }, [form.username, form.password]);

  return (
    <SettingsPageStack>
      {canUseProxy && (
        <SettingsSection title={t('networkPanel.network-proxy')}>
          <SettingsCard>
            <SettingsRow icon={<Wifi />} title={t('networkPanel.network-proxy')}>
              <Switch
                checked={form.enabled}
                onCheckedChange={(checked) => {
                  void handleProxyToggle(checked);
                }}
                disabled={isProxyToggling}
                aria-label={t('networkPanel.enable-network-proxy')}
              />
            </SettingsRow>

            {form.enabled && (
              <>
                <SettingsDivider />
                <div className="space-y-4 px-3.5 py-3.5">
                  <div>
                    <label
                      id="proxy-type-label"
                      className="mb-2 block text-label font-medium text-foreground"
                    >
                      {t('networkPanel.proxy-type')}
                    </label>
                    <RadioGroup
                      aria-labelledby="proxy-type-label"
                      value={form.type}
                      onValueChange={(value) => setForm({ ...form, type: value as ProxyType })}
                      className="grid max-w-md grid-cols-2 gap-2"
                    >
                      {(['http', 'socks5'] as ProxyType[]).map((type) => {
                        const isSelected = form.type === type;
                        return (
                          <label
                            key={type}
                            onClick={() => setForm({ ...form, type })}
                            className={cn(
                              'flex cursor-pointer items-center gap-2.5 rounded-md px-3 py-2 transition-[background-color,box-shadow] duration-micro ease-out-subtle hover:duration-instant',
                              isSelected
                                ? 'bg-fill-selected shadow-elev-0'
                                : 'bg-sunken/60 shadow-elev-0 hover:bg-fill-hover',
                            )}
                          >
                            <RadioGroupItem
                              value={type}
                              id={`proxy-type-${type}`}
                              aria-label={type.toUpperCase()}
                            />
                            <span className="text-label font-medium uppercase text-foreground">
                              {type}
                            </span>
                          </label>
                        );
                      })}
                    </RadioGroup>
                  </div>

                  <div className="grid grid-cols-3 gap-3">
                    <FormField
                      id="proxy-host"
                      label={t('networkPanel.host')}
                      error={validation.errors.proxyHost}
                      className="col-span-2"
                    >
                      {(fieldProps) => (
                        <Input
                          {...fieldProps}
                          ref={validation.registerField('proxyHost')}
                          type="text"
                          value={form.host}
                          onChange={(e) => {
                            validation.clearError('proxyHost');
                            setForm({ ...form, host: e.target.value });
                          }}
                          placeholder="127.0.0.1"
                        />
                      )}
                    </FormField>
                    <FormField
                      id="proxy-port"
                      label={t('networkPanel.port')}
                      error={validation.errors.proxyPort}
                    >
                      {(fieldProps) => (
                        <NumberInput
                          {...fieldProps}
                          ref={validation.registerField('proxyPort')}
                          value={form.port || undefined}
                          onChange={(value) => {
                            validation.clearError('proxyPort');
                            setForm({ ...form, port: value ?? 0 });
                          }}
                          placeholder="7890"
                          min={0}
                          allowUndefined
                          className="w-full"
                        />
                      )}
                    </FormField>
                  </div>

                  <div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setShowAuth(!showAuth)}
                      className="-ml-2 text-secondary hover:text-foreground"
                    >
                      {showAuth
                        ? t('networkPanel.hide-authentication')
                        : t('networkPanel.authentication-optional')}
                    </Button>

                    {showAuth && (
                      <div className="mt-2.5 grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                          <label
                            htmlFor="proxy-username"
                            className="mb-1.5 block text-label font-medium text-foreground"
                          >
                            {t('networkPanel.username')}
                          </label>
                          <Input
                            id="proxy-username"
                            type="text"
                            value={form.username || ''}
                            onChange={(e) =>
                              setForm({ ...form, username: e.target.value || undefined })
                            }
                            placeholder={t('networkPanel.optional')}
                          />
                        </div>
                        <div>
                          <label
                            htmlFor="proxy-password"
                            className="mb-1.5 block text-label font-medium text-foreground"
                          >
                            {t('networkPanel.password')}
                          </label>
                          <PasswordInput
                            id="proxy-password"
                            autoComplete="new-password"
                            value={form.password || ''}
                            onChange={(e) =>
                              setForm({ ...form, password: e.target.value || undefined })
                            }
                            placeholder={t('networkPanel.optional')}
                            showLabel={t('networkPanel.show-password')}
                            hideLabel={t('networkPanel.hide-password')}
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <Button
                      type="button"
                      variant="outline"
                      size="md"
                      onClick={handleTest}
                      disabled={testing || !form.host || !form.port}
                    >
                      {testing ? (
                        <>
                          <LoaderCircle className="size-4 animate-spin" />
                          <span>{t('networkPanel.testing')}</span>
                        </>
                      ) : (
                        <>
                          <Plug className="size-4" />
                          <span>{t('networkPanel.test-connection')}</span>
                        </>
                      )}
                    </Button>

                    <Button
                      type="button"
                      variant="primary"
                      size="md"
                      onClick={() => void handleSave()}
                      disabled={saving || !hasChanges}
                    >
                      {saving ? (
                        <>
                          <LoaderCircle className="size-4 animate-spin" />
                          <span>{t('networkPanel.saving')}</span>
                        </>
                      ) : (
                        t('networkPanel.save')
                      )}
                    </Button>
                  </div>

                  {testResult && (
                    <SettingsNotice
                      tone={testResult.success ? 'success' : 'destructive'}
                      icon={testResult.success ? <CircleCheck /> : <CircleX />}
                    >
                      {testResult.success
                        ? t('networkPanel.proxy-connection-successful')
                        : testResult.error || t('networkPanel.proxy-connection-failed')}
                    </SettingsNotice>
                  )}
                </div>
              </>
            )}
          </SettingsCard>
        </SettingsSection>
      )}

      <SettingsSection title={t('networkPanel.remote-download')}>
        <SettingsCard>
          <SettingsRow icon={<Download />} title={t('networkPanel.remote-download')}>
            <Switch
              checked={rpcForm.enabled}
              onCheckedChange={(enabled) => void handleRpcToggle(enabled)}
              disabled={isRpcToggling}
              aria-label={t('networkPanel.enable-remote-download')}
            />
          </SettingsRow>

          {rpcForm.enabled && (
            <>
              <SettingsDivider />
              <div className="space-y-4 px-3.5 py-3.5">
                <div className="grid grid-cols-3 gap-3">
                  <FormField
                    id="rpc-host"
                    label={t('networkPanel.host')}
                    error={validation.errors.rpcHost}
                    className="col-span-2"
                  >
                    {(fieldProps) => (
                      <Input
                        {...fieldProps}
                        ref={validation.registerField('rpcHost')}
                        type="text"
                        value={rpcForm.host}
                        onChange={(e) => {
                          validation.clearError('rpcHost');
                          setRpcForm({ ...rpcForm, host: e.target.value });
                        }}
                        placeholder="127.0.0.1"
                      />
                    )}
                  </FormField>
                  <FormField
                    id="rpc-port"
                    label={t('networkPanel.port')}
                    error={validation.errors.rpcPort}
                  >
                    {(fieldProps) => (
                      <NumberInput
                        {...fieldProps}
                        ref={validation.registerField('rpcPort')}
                        value={rpcForm.port || undefined}
                        onChange={(value) => {
                          validation.clearError('rpcPort');
                          setRpcForm({ ...rpcForm, port: value ?? 0 });
                        }}
                        placeholder="6800"
                        min={0}
                        allowUndefined
                        className="w-full"
                      />
                    )}
                  </FormField>
                </div>

                <div>
                  <label
                    htmlFor="rpc-secret"
                    className="mb-1.5 block text-label font-medium text-foreground"
                  >
                    {t('networkPanel.secret')}
                  </label>
                  <PasswordInput
                    id="rpc-secret"
                    autoComplete="new-password"
                    value={rpcForm.secret || ''}
                    onChange={(e) => {
                      setRpcForm({ ...rpcForm, secret: e.target.value || undefined });
                      if (e.target.value) clearStoredSecret();
                    }}
                    placeholder={
                      hasStoredSecret
                        ? t('networkPanel.secret-saved-leave-blank-to-keep')
                        : t('networkPanel.optional-aria2-rpc-secret')
                    }
                    showLabel={t('networkPanel.show-secret')}
                    hideLabel={t('networkPanel.hide-secret')}
                  />
                </div>

                <div className="space-y-1 text-label-sm text-secondary">
                  <p>{t('networkPanel.requires-aria2-with-rpc-enabled-aria2c-enable-rp')}</p>
                  <p>{t('networkPanel.adjust-github-release-request-egress-under-setti')}</p>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="md"
                    onClick={handleRpcTest}
                    disabled={rpcTesting || !rpcForm.host || !rpcForm.port}
                  >
                    {rpcTesting ? (
                      <>
                        <LoaderCircle className="size-4 animate-spin" />
                        <span>{t('networkPanel.testing')}</span>
                      </>
                    ) : (
                      <>
                        <Plug className="size-4" />
                        <span>{t('networkPanel.test-connection')}</span>
                      </>
                    )}
                  </Button>

                  <Button
                    type="button"
                    variant="primary"
                    size="md"
                    onClick={() => void handleRpcSave()}
                    disabled={rpcSaving || !rpcHasChanges}
                  >
                    {rpcSaving ? (
                      <>
                        <LoaderCircle className="size-4 animate-spin" />
                        <span>{t('networkPanel.saving')}</span>
                      </>
                    ) : (
                      t('networkPanel.save')
                    )}
                  </Button>
                </div>

                {rpcTestResult &&
                  (() => {
                    if (rpcTestResult.success) {
                      return (
                        <SettingsNotice tone="success" icon={<CircleCheck />}>
                          {`${t('networkPanel.connection-successful')}${rpcTestResult.version ? ` (aria2 v${rpcTestResult.version})` : ''}`}
                        </SettingsNotice>
                      );
                    }
                    const formatted = formatRpcDownloadError(rpcTestResult, t);
                    return (
                      <SettingsNotice tone="destructive" icon={<CircleX />}>
                        <div className="space-y-1">
                          <p className="font-medium">{formatted.message}</p>
                          {formatted.hint && (
                            <p className="text-label-sm opacity-90">{formatted.hint}</p>
                          )}
                          {formatted.detail && formatted.detail !== formatted.message && (
                            <details className="pt-0.5 text-caption opacity-80">
                              <summary className="cursor-pointer select-none rounded-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                                {t('services:rpcDownloadError.technical-details')}
                              </summary>
                              <p className="mt-1 break-all font-mono">{formatted.detail}</p>
                            </details>
                          )}
                        </div>
                      </SettingsNotice>
                    );
                  })()}
              </div>
            </>
          )}
        </SettingsCard>
      </SettingsSection>
      {canConfigureDownloadDir && (
        <SettingsSection title={t('settings:releaseDownloadDir.section')}>
          <SettingsCard>
            <div className="space-y-3 px-3.5 py-3.5" data-testid="release-download-dir-section">
              <div className="flex items-start gap-2.5">
                <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md bg-sunken text-tertiary">
                  <FolderOpen className="size-4" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <h4 className="text-label font-medium text-foreground">
                    {t('settings:releaseDownloadDir.title')}
                  </h4>
                  <p className="text-label-sm text-secondary">
                    {t('settings:releaseDownloadDir.description')}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Input
                  type="text"
                  readOnly
                  value={downloadDirInfo?.downloadDir ?? ''}
                  placeholder={t('settings:releaseDownloadDir.default-placeholder')}
                  aria-label={t('settings:releaseDownloadDir.title')}
                  className="min-w-[240px] flex-1 font-mono text-mono-ui"
                  data-testid="release-download-dir-input"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isUpdatingDownloadDir}
                  onClick={() => void selectDownloadDir()}
                  data-testid="release-download-dir-select"
                >
                  {isUpdatingDownloadDir ? (
                    <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <FolderOpen className="size-3.5" aria-hidden="true" />
                  )}
                  <span>{t('settings:releaseDownloadDir.choose')}</span>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={isUpdatingDownloadDir || !downloadDirInfo?.isCustom}
                  onClick={() => void resetDownloadDir()}
                  data-testid="release-download-dir-reset"
                >
                  <RotateCcw className="size-3.5" aria-hidden="true" />
                  <span>{t('settings:releaseDownloadDir.reset')}</span>
                </Button>
              </div>

              {downloadDirInfo && (
                <p className="text-caption text-tertiary">
                  {downloadDirInfo.isCustom
                    ? t('settings:releaseDownloadDir.custom-hint', {
                        defaultDir: downloadDirInfo.defaultDir,
                      })
                    : t('settings:releaseDownloadDir.using-default')}
                </p>
              )}

              {downloadDirError && (
                <SettingsNotice tone="destructive" icon={<CircleX />}>
                  {downloadDirError}
                </SettingsNotice>
              )}
            </div>
          </SettingsCard>
        </SettingsSection>
      )}
    </SettingsPageStack>
  );
};

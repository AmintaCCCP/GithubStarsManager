import { TranslateFn } from '../../i18n/useT';
import { Input } from '../ui/input';
import { PasswordInput } from '../ui/password-input';
import { FormField } from '../ui/form-field';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { RadioGroup, RadioGroupItem } from '../ui/radio-group';
import React from 'react';
import {
  Server,
  Plug,
  RefreshCw,
  Upload,
  Download,
  CircleCheckBig,
  CircleAlert,
  Info,
  Route,
  Key,
  Save,
} from 'lucide-react';
import {
  useBackendSettingsActions,
  type BackendSettingsField,
} from '../../features/settings/hooks/useBackendSettingsActions';
import { useFormValidation } from '../../hooks/useFormValidation';
import { useAppStore } from '../../store/useAppStore';
import type { RouteMode } from '../../types';
import { cn } from '../../lib/utils';
import {
  SettingsCard,
  SettingsDisclosure,
  SettingsDivider,
  SettingsNotice,
  SettingsPageStack,
  SettingsRow,
  SettingsSection,
} from './SettingsPrimitives';
import { useSettingsDirtyGuard } from './SettingsDirtyContext';

interface BackendPanelProps {
  t: TranslateFn;
}

export const BackendPanel: React.FC<BackendPanelProps> = ({ t }) => {
  const {
    status,
    health,
    urlInput,
    secretInput,
    hasUnsavedChanges,
    backendAvailable,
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
    syncToBackend: handleSyncToBackend,
    syncFromBackend: handleSyncFromBackend,
  } = useBackendSettingsActions();
  const validation = useFormValidation<BackendSettingsField>();
  const routeMode = useAppStore((state) => state.routeMode);
  const setRouteMode = useAppStore((state) => state.setRouteMode);

  const handleSaveSettings = async (): Promise<boolean> => {
    validation.clearAllErrors();
    const result = await saveSettings();
    if (result && !result.ok && result.fieldErrors) {
      validation.setFieldErrors(result.fieldErrors, { fieldOrder: ['url', 'secret'] });
      return false;
    }
    return Boolean(result?.ok);
  };

  const handleTestConnection = async () => {
    validation.clearAllErrors();
    const result = await testConnection();
    if (result && !result.ok && result.fieldErrors) {
      validation.setFieldErrors(result.fieldErrors, { fieldOrder: ['url', 'secret'] });
    }
  };

  useSettingsDirtyGuard({
    isDirty: hasUnsavedChanges,
    onSave: handleSaveSettings,
    onDiscard: () => {
      discardDrafts();
      validation.clearAllErrors();
    },
  });

  const routeOptions: Array<{ value: RouteMode; label: string; hint: string }> = [
    {
      value: 'auto',
      label: t('backendPanel.auto'),
      hint: t('backendPanel.use-backend-when-available-otherwise-this-device'),
    },
    {
      value: 'backend',
      label: t('backendPanel.prefer-backend'),
      hint: t('backendPanel.backend-proxied-request-families-prefer-the-back'),
    },
    {
      value: 'browser',
      label: t('backendPanel.browser-direct'),
      hint: t('backendPanel.skip-backend-proxying-and-use-this-device-networ'),
    },
  ];

  const getStatusIcon = () => {
    switch (status) {
      case 'connected':
        return <CircleCheckBig className="size-3.5" />;
      case 'checking':
        return <RefreshCw className="size-3.5 animate-spin" />;
      default:
        return <CircleAlert className="size-3.5" />;
    }
  };

  const getStatusText = () => {
    switch (status) {
      case 'connected':
        return t('backendPanel.connected');
      case 'checking':
        return t('backendPanel.checking');
      case 'auth_failed':
        return t('backendPanel.auth-failed');
      default:
        return t('backendPanel.not-connected');
    }
  };

  const getStatusDescription = () => {
    if (status === 'auth_failed') {
      return t('backendPanel.auth-failed-kept-previous');
    }
    if (status === 'connected' && health) {
      return `${t('backendPanel.connection-ok')} · ${t('backendPanel.version')}: ${health.version}`;
    }
    return t('backendPanel.the-backend-url-is-shared-with-the-login-screen');
  };

  return (
    <SettingsPageStack>
      <SettingsSection>
        <SettingsCard>
          <SettingsRow
            icon={<Server />}
            title={t('backendPanel.backend-server')}
            description={getStatusDescription()}
          >
            <Badge
              variant={
                status === 'connected'
                  ? 'success'
                  : status === 'checking'
                    ? 'secondary'
                    : 'destructive'
              }
              className="gap-1.5 px-2 py-0.5 text-label-sm"
            >
              {getStatusIcon()}
              <span>{getStatusText()}</span>
            </Badge>
          </SettingsRow>
          <SettingsDivider />
          <div className="space-y-3 px-3.5 py-3">
            <FormField
              id="backend-url"
              label={t('backendPanel.backend-url')}
              error={validation.errors.url}
            >
              {(fieldProps) => (
                <Input
                  {...fieldProps}
                  ref={validation.registerField('url')}
                  type="url"
                  value={urlInput}
                  onChange={(e) => {
                    validation.clearError('url');
                    setUrlInput(e.target.value);
                  }}
                  placeholder="https://example.com"
                />
              )}
            </FormField>
            <FormField
              id="backend-api-secret"
              label={t('backendPanel.api-secret')}
              error={validation.errors.secret}
              hint={t('backendPanel.api-secret-helper')}
            >
              {(fieldProps) => (
                <PasswordInput
                  {...fieldProps}
                  ref={validation.registerField('secret')}
                  autoComplete="new-password"
                  leadingIcon={<Key className="size-4" aria-hidden="true" />}
                  value={secretInput}
                  onChange={(e) => {
                    validation.clearError('secret');
                    setSecretInput(e.target.value);
                  }}
                  placeholder={t('backendPanel.enter-backend-api-secret')}
                />
              )}
            </FormField>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                size="md"
                onClick={() => void handleTestConnection()}
                disabled={isTesting || isSaving}
              >
                {isTesting ? (
                  <RefreshCw className="size-4 animate-spin" />
                ) : (
                  <Plug className="size-4" />
                )}
                <span>{t('backendPanel.test-connection')}</span>
              </Button>
              <Button
                type="button"
                variant="primary"
                size="md"
                onClick={() => void handleSaveSettings()}
                disabled={!hasUnsavedChanges || isSaving || isTesting}
              >
                {isSaving ? (
                  <RefreshCw className="size-4 animate-spin" />
                ) : (
                  <Save className="size-4" />
                )}
                <span>{t('backendPanel.save-settings')}</span>
              </Button>
            </div>

            {savedOfflineNotice && (
              <SettingsNotice tone="neutral" icon={<Info />}>
                {t('backendPanel.saved-offline-notice')}
              </SettingsNotice>
            )}
            {authError && (
              <SettingsNotice tone="destructive" icon={<CircleAlert />}>
                {authError}
              </SettingsNotice>
            )}
          </div>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title={t('backendPanel.network-request-routing')}
        description={t('backendPanel.choose-where-backend-proxied-github-release-requ')}
      >
        <SettingsCard>
          <RadioGroup
            value={routeMode}
            onValueChange={(value) => setRouteMode(value as RouteMode)}
            className="gap-0"
          >
            {routeOptions.map((option, index) => (
              <React.Fragment key={option.value}>
                {index > 0 && <SettingsDivider />}
                <label
                  htmlFor={`route-mode-${option.value}`}
                  className={cn(
                    'flex cursor-pointer items-start gap-3 px-3.5 py-2.5 transition-[background-color] duration-micro ease-out-subtle hover:bg-fill-hover hover:duration-instant',
                    routeMode === option.value && 'bg-fill-selected/50',
                  )}
                >
                  <RadioGroupItem
                    value={option.value}
                    id={`route-mode-${option.value}`}
                    className="mt-0.5"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-label font-medium text-foreground">
                      <Route className="size-3.5 text-tertiary" aria-hidden="true" />
                      <span>{option.label}</span>
                    </div>
                    <div className="mt-px text-label-sm leading-[18px] text-secondary">
                      {option.hint}
                    </div>
                  </div>
                </label>
              </React.Fragment>
            ))}
          </RadioGroup>
        </SettingsCard>
        {!backendAvailable && (
          <SettingsNotice tone="warning" live={false} icon={<CircleAlert />}>
            {t('backendPanel.the-backend-is-unreachable-right-now-so-auto-pre')}
          </SettingsNotice>
        )}
        <SettingsDisclosure title={t('backendPanel.technical-details')}>
          <p>{t('backendPanel.api-secret-env-note')}</p>
          <p>{t('backendPanel.tip-pick-browser-direct-when-the-server-e-g-a-ma')}</p>
        </SettingsDisclosure>
      </SettingsSection>

      {backendAvailable && (
        <SettingsSection title={t('backendPanel.sync-to-backend')}>
          <SettingsCard>
            <SettingsRow
              icon={<Upload />}
              title={t('backendPanel.sync-to-backend')}
              description={t('backendPanel.upload-local-data-to-backend')}
            >
              <Button
                type="button"
                variant="primary"
                size="md"
                onClick={handleSyncToBackend}
                disabled={isSyncingToBackend}
              >
                {isSyncingToBackend ? (
                  <RefreshCw className="size-4 animate-spin" />
                ) : (
                  <Upload className="size-4" />
                )}
                <span>
                  {isSyncingToBackend ? t('backendPanel.syncing') : t('backendPanel.start-sync')}
                </span>
              </Button>
            </SettingsRow>
            <SettingsDivider />
            <SettingsRow
              icon={<Download />}
              title={t('backendPanel.sync-from-backend')}
              description={t('backendPanel.download-data-from-backend-to-local')}
            >
              <Button
                type="button"
                variant="outline"
                size="md"
                onClick={handleSyncFromBackend}
                disabled={isSyncingFromBackend}
              >
                {isSyncingFromBackend ? (
                  <RefreshCw className="size-4 animate-spin" />
                ) : (
                  <Download className="size-4" />
                )}
                <span>
                  {isSyncingFromBackend ? t('backendPanel.syncing') : t('backendPanel.start-sync')}
                </span>
              </Button>
            </SettingsRow>
          </SettingsCard>
        </SettingsSection>
      )}

      <SettingsSection title={t('backendPanel.sync-includes')}>
        <SettingsCard className="px-3.5 py-3">
          <ul className="space-y-1 text-label-sm text-secondary">
            <li>• {t('backendPanel.github-stars-repository-list')}</li>
            <li>• {t('backendPanel.release-information')}</li>
            <li>• {t('backendPanel.ai-service-configurations')}</li>
            <li>• {t('backendPanel.webdav-configurations')}</li>
            <li>• {t('backendPanel.category-visibility-settings')}</li>
          </ul>
        </SettingsCard>
      </SettingsSection>
    </SettingsPageStack>
  );
};

import { TranslateFn } from '../../i18n/useT';
import { Input } from '../ui/input';
import { FormField } from '../ui/form-field';
import { Button } from '../ui/button';
import { RadioGroup, RadioGroupItem } from '../ui/radio-group';
import React, { useRef, useState } from 'react';
import { Check, Cloud, Plus, PenLine, Trash2, X, Plug, RefreshCw } from 'lucide-react';
import { WebDAVConfig } from '../../types';
import { useAppStore } from '../../store/useAppStore';
import { useShallow } from 'zustand/react/shallow';
import { useWebDAVActions, type WebDAVField } from '../../features/settings/hooks/useWebDAVActions';
import { useDialog } from '../../hooks/useDialog';
import { useFormValidation } from '../../hooks/useFormValidation';
import { Modal } from '../Modal';
import { cn } from '../../lib/utils';
import {
  SettingsCard,
  SettingsDivider,
  SettingsPageStack,
  SettingsSection,
} from './SettingsPrimitives';

interface WebDAVPanelProps {
  t: TranslateFn;
}

const WEBDAV_FIELD_ORDER: readonly WebDAVField[] = [
  'name',
  'url',
  'username',
  'password',
  'path',
  'customUserAgent',
];

export const WebDAVPanel: React.FC<WebDAVPanelProps> = ({ t }) => {
  const {
    webdavConfigs,
    activeWebDAVConfig,
    deleteWebDAVConfig,
    setActiveWebDAVConfig,
  } = useAppStore(useShallow((state) => ({
    webdavConfigs: state.webdavConfigs,
    activeWebDAVConfig: state.activeWebDAVConfig,
    deleteWebDAVConfig: state.deleteWebDAVConfig,
    setActiveWebDAVConfig: state.setActiveWebDAVConfig,
  })));

  const { confirm } = useDialog();
  const { testingId, save, test } = useWebDAVActions();

  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  // 弹窗没有 DialogTrigger，Radix 会把焦点丢到 body；关闭时还给打开它的按钮。
  const openerRef = useRef<HTMLElement | null>(null);

  const [form, setForm] = useState({
    name: '',
    url: '',
    username: '',
    password: '',
    path: '/',
    customUserAgent: '',
  });
  const validation = useFormValidation<WebDAVField>();

  const resetForm = () => {
    setForm({
      name: '',
      url: '',
      username: '',
      password: '',
      path: '/',
      customUserAgent: '',
    });
    validation.clearAllErrors();
    setShowForm(false);
    setEditingId(null);
  };

  const handleSave = () => {
    const result = save(form, editingId);
    if (result.ok) {
      resetForm();
    } else {
      validation.setFieldErrors(result.fieldErrors, { fieldOrder: WEBDAV_FIELD_ORDER });
    }
  };

  const handleAdd = (opener: HTMLElement) => {
    openerRef.current = opener;
    resetForm();
    setShowForm(true);
  };

  const handleClose = () => {
    const opener = openerRef.current;
    if (opener?.isConnected) opener.focus();
    resetForm();
  };

  const handleCloseAutoFocus = (event: Event) => {
    if (openerRef.current?.isConnected) event.preventDefault();
    handleClose();
  };

  const handleEdit = (config: WebDAVConfig, opener: HTMLElement) => {
    openerRef.current = opener;
    setForm({
      name: config.name,
      url: config.url,
      username: config.username,
      password: config.password,
      path: config.path,
      customUserAgent: config.customUserAgent ?? '',
    });
    validation.clearAllErrors();
    setEditingId(config.id);
    setShowForm(true);
  };

  const handleTest = (config: WebDAVConfig) => test(config);

  const editingConfig = editingId ? webdavConfigs.find((config) => config.id === editingId) : undefined;
  const isFormDirty = showForm && (
    editingConfig
      ? (
        form.name !== editingConfig.name ||
        form.url !== editingConfig.url ||
        form.username !== editingConfig.username ||
        form.password !== editingConfig.password ||
        form.path !== editingConfig.path ||
        form.customUserAgent !== (editingConfig.customUserAgent ?? '')
      )
      : (
        form.name !== '' ||
        form.url !== '' ||
        form.username !== '' ||
        form.password !== '' ||
        form.path !== '/' ||
        form.customUserAgent !== ''
      )
  );

  return (
    <SettingsPageStack>
      <SettingsSection
        title={t('webDAVPanel.active-webdav-configuration')}
        actions={(
          <div className="flex items-center gap-2">
            {showForm && (
              <Button type="button" variant="outline" size="sm" onClick={handleClose}>
                <X className="size-3.5" />
                <span>{t('webDAVPanel.cancel')}</span>
              </Button>
            )}
            <Button type="button" variant="primary" size="sm" onClick={(event) => handleAdd(event.currentTarget)}>
              <Plus className="size-3.5" />
              <span>{t('webDAVPanel.add-webdav')}</span>
            </Button>
          </div>
        )}
      >
        {webdavConfigs.length === 0 ? (
          <SettingsCard className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
            <Cloud className="size-10 text-tertiary stroke-[1.5]" aria-hidden="true" />
            <p className="text-label font-medium text-foreground">
              {t('webDAVPanel.no-webdav-services-configured-yet')}
            </p>
            <p className="max-w-sm text-label-sm text-secondary">
              {t('webDAVPanel.click-the-button-above-to-add-webdav-configurati')}
            </p>
          </SettingsCard>
        ) : (
          <SettingsCard>
            <RadioGroup
              value={activeWebDAVConfig || ''}
              onValueChange={setActiveWebDAVConfig}
              aria-label={t('webDAVPanel.active-webdav-configuration')}
              className="gap-0"
            >
              {webdavConfigs.map((config, index) => {
                const isSelected = config.id === activeWebDAVConfig;
                return (
                  <React.Fragment key={config.id}>
                    {index > 0 && <SettingsDivider />}
                    <div
                      className={cn(
                        'flex min-h-14 items-center justify-between gap-4 px-3.5 py-2.5 transition-[background-color] duration-micro ease-out-subtle hover:bg-fill-hover hover:duration-instant',
                        isSelected && 'bg-fill-selected/50',
                      )}
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        <RadioGroupItem
                          value={config.id}
                          id={`active-webdav-${config.id}`}
                          aria-label={config.name || t('webDAVPanel.webdav-configuration-2')}
                        />
                        <div className="min-w-0 flex-1">
                          <h4 className="truncate text-label font-medium text-foreground">{config.name}</h4>
                          <p className="mt-px truncate text-label-sm text-secondary">
                            {config.url} • {config.path}
                          </p>
                          {config.passwordStatus === 'decrypt_failed' && (
                            <p className="mt-1 text-label-sm text-warning">
                              {t('webDAVPanel.the-stored-webdav-password-could-not-be-decrypte')}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          onClick={() => handleTest(config)}
                          disabled={testingId === config.id}
                          aria-label={t('webDAVPanel.test-connection')}
                          title={t('webDAVPanel.test-connection')}
                        >
                          {testingId === config.id ? (
                            <RefreshCw className="size-4 animate-spin text-secondary" />
                          ) : (
                            <Plug className="size-4 text-secondary" />
                          )}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          onClick={(event) => handleEdit(config, event.currentTarget)}
                          aria-label={t('webDAVPanel.edit')}
                          title={t('webDAVPanel.edit')}
                        >
                          <PenLine className="size-4 text-secondary" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          onClick={async () => {
                            const confirmed = await confirm(
                              t('webDAVPanel.delete-webdav-configuration'),
                              t('webDAVPanel.this-action-cannot-be-undone'),
                              { type: 'danger', confirmText: t('webDAVPanel.delete') },
                            );
                            if (confirmed) {
                              deleteWebDAVConfig(config.id);
                            }
                          }}
                          aria-label={t('webDAVPanel.delete')}
                          title={t('webDAVPanel.delete')}
                          className="text-destructive hover:bg-destructive-tint hover:text-destructive"
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      </div>
                    </div>
                  </React.Fragment>
                );
              })}
            </RadioGroup>
          </SettingsCard>
        )}
      </SettingsSection>

      <Modal
        isOpen={showForm}
        onClose={handleClose}
        onCloseAutoFocus={handleCloseAutoFocus}
        title={editingId ? t('webDAVPanel.edit-webdav-configuration') : t('webDAVPanel.add-webdav-configuration')}
        maxWidth="max-w-2xl"
        scrollable
        hasUnsavedChanges={isFormDirty}
        closeDisabled={testingId !== null}
        footer={({ requestClose }) => (
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="md" onClick={requestClose} disabled={testingId !== null}>
              <X className="size-4" />
              <span>{t('webDAVPanel.cancel')}</span>
            </Button>
            <Button type="button" variant="primary" size="md" onClick={handleSave} disabled={testingId !== null}>
              <Check className="size-4" />
              <span>{t('webDAVPanel.save')}</span>
            </Button>
          </div>
        )}
      >
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <FormField
            id="webdav-name"
            label={t('webDAVPanel.configuration-name')}
            required
            error={validation.errors.name}
          >
            {(fieldProps) => (
              <Input
                {...fieldProps}
                ref={validation.registerField('name')}
                type="text"
                value={form.name}
                onChange={(e) => {
                  validation.clearError('name');
                  setForm((prev) => ({ ...prev, name: e.target.value }));
                }}
                placeholder={t('webDAVPanel.e-g-nutstore')}
              />
            )}
          </FormField>

          <FormField
            id="webdav-url"
            label={t('webDAVPanel.webdav-url')}
            required
            error={validation.errors.url}
          >
            {(fieldProps) => (
              <Input
                {...fieldProps}
                ref={validation.registerField('url')}
                type="url"
                value={form.url}
                onChange={(e) => {
                  validation.clearError('url');
                  setForm((prev) => ({ ...prev, url: e.target.value }));
                }}
                placeholder="https://dav.jianguoyun.com/dav/"
              />
            )}
          </FormField>

          <FormField
            id="webdav-username"
            label={t('webDAVPanel.username')}
            required
            error={validation.errors.username}
          >
            {(fieldProps) => (
              <Input
                {...fieldProps}
                ref={validation.registerField('username')}
                type="text"
                value={form.username}
                onChange={(e) => {
                  validation.clearError('username');
                  setForm((prev) => ({ ...prev, username: e.target.value }));
                }}
                placeholder={t('webDAVPanel.webdav-username')}
              />
            )}
          </FormField>

          <FormField
            id="webdav-password"
            label={t('webDAVPanel.password')}
            required
            error={validation.errors.password}
          >
            {(fieldProps) => (
              <Input
                {...fieldProps}
                ref={validation.registerField('password')}
                type="password"
                value={form.password}
                onChange={(e) => {
                  validation.clearError('password');
                  setForm((prev) => ({ ...prev, password: e.target.value }));
                }}
                placeholder={t('webDAVPanel.webdav-password')}
              />
            )}
          </FormField>

          <FormField
            id="webdav-path"
            label={t('webDAVPanel.path')}
            required
            error={validation.errors.path}
            className="md:col-span-2"
          >
            {(fieldProps) => (
              <Input
                {...fieldProps}
                ref={validation.registerField('path')}
                type="text"
                value={form.path}
                onChange={(e) => {
                  validation.clearError('path');
                  setForm((prev) => ({ ...prev, path: e.target.value }));
                }}
                placeholder="/github-stars-manager/"
              />
            )}
          </FormField>

          <FormField
            id="webdav-custom-user-agent"
            label={t('webDAVPanel.custom-user-agent')}
            hint={t('webDAVPanel.custom-user-agent-hint')}
            error={validation.errors.customUserAgent}
            className="md:col-span-2"
          >
            {(fieldProps) => (
              <Input
                {...fieldProps}
                ref={validation.registerField('customUserAgent')}
                type="text"
                value={form.customUserAgent}
                onChange={(e) => {
                  validation.clearError('customUserAgent');
                  setForm((prev) => ({ ...prev, customUserAgent: e.target.value }));
                }}
                placeholder="rclone/v1.68.0"
              />
            )}
          </FormField>
        </div>
      </Modal>
    </SettingsPageStack>
  );
};

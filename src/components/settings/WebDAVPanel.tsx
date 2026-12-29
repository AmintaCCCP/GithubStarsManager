import { TranslateFn } from '../../i18n/useT';
import { Input } from '../ui/input';
import { PasswordInput } from '../ui/password-input';
import { FormField } from '../ui/form-field';
import { Button } from '../ui/button';
import React, { useState } from 'react';
import { Check, Cloud, Plug, RefreshCw, X } from 'lucide-react';
import { WebDAVConfig } from '../../types';
import { useAppStore } from '../../store/useAppStore';
import { useShallow } from 'zustand/react/shallow';
import { useWebDAVActions, type WebDAVField } from '../../features/settings/hooks/useWebDAVActions';
import { useDialog } from '../../hooks/useDialog';
import { useFormValidation } from '../../hooks/useFormValidation';
import { Modal } from '../Modal';
import { SettingsPageStack, SettingsSubheading } from './SettingsPrimitives';
import { SettingsConfigList, useModalOpenerFocus } from './SettingsConfigList';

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
  const { webdavConfigs, activeWebDAVConfig, deleteWebDAVConfig, setActiveWebDAVConfig } =
    useAppStore(
      useShallow((state) => ({
        webdavConfigs: state.webdavConfigs,
        activeWebDAVConfig: state.activeWebDAVConfig,
        deleteWebDAVConfig: state.deleteWebDAVConfig,
        setActiveWebDAVConfig: state.setActiveWebDAVConfig,
      })),
    );

  const { confirm } = useDialog();
  const { testingId, testingForm, save, test, testDraft } = useWebDAVActions();
  const isTestingModal = testingId !== null || testingForm;

  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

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

  const { recordOpener, markClosing, handleCloseAutoFocus } = useModalOpenerFocus(
    showForm,
    resetForm,
  );

  const handleSave = () => {
    const result = save(form, editingId);
    if (result.ok) {
      markClosing(false);
      resetForm();
    } else {
      validation.setFieldErrors(result.fieldErrors, { fieldOrder: WEBDAV_FIELD_ORDER });
    }
  };

  const handleTestDraft = async () => {
    validation.clearAllErrors();
    const result = await testDraft(form);
    if (!result.ok) {
      validation.setFieldErrors(result.fieldErrors, { fieldOrder: WEBDAV_FIELD_ORDER });
    }
  };

  const handleAdd = (opener: HTMLElement) => {
    recordOpener(opener);
    resetForm();
    setShowForm(true);
  };

  const handleClose = () => {
    markClosing(true);
    setShowForm(false);
  };

  const handleEdit = (config: WebDAVConfig, opener: HTMLElement) => {
    recordOpener(opener);
    setForm({
      name: config.name ?? '',
      url: config.url ?? '',
      username: config.username ?? '',
      password: config.password ?? '',
      path: config.path ?? '/',
      customUserAgent: config.customUserAgent ?? '',
    });
    validation.clearAllErrors();
    setEditingId(config.id);
    setShowForm(true);
  };

  const handleTest = (config: WebDAVConfig) => test(config);

  const editingConfig = editingId
    ? webdavConfigs.find((config) => config.id === editingId)
    : undefined;
  const isFormDirty =
    showForm &&
    (editingConfig
      ? form.name !== (editingConfig.name ?? '') ||
        form.url !== (editingConfig.url ?? '') ||
        form.username !== (editingConfig.username ?? '') ||
        form.password !== (editingConfig.password ?? '') ||
        form.path !== (editingConfig.path ?? '/') ||
        form.customUserAgent !== (editingConfig.customUserAgent ?? '')
      : form.name !== '' ||
        form.url !== '' ||
        form.username !== '' ||
        form.password !== '' ||
        form.path !== '/' ||
        form.customUserAgent !== '');

  return (
    <SettingsPageStack>
      <SettingsConfigList
        title={t('webDAVPanel.active-webdav-configuration')}
        items={webdavConfigs}
        activeId={activeWebDAVConfig}
        onSelect={setActiveWebDAVConfig}
        radioIdPrefix="active-webdav"
        getItemAriaLabel={(config) => config.name || t('webDAVPanel.webdav-configuration-2')}
        renderItemContent={(config) => (
          <>
            <SettingsSubheading className="truncate">{config.name}</SettingsSubheading>
            <p className="mt-px truncate text-label-sm text-secondary">
              {config.url} • {config.path}
            </p>
            {config.passwordStatus === 'decrypt_failed' && (
              <p className="mt-1 text-label-sm text-warning">
                {t('webDAVPanel.the-stored-webdav-password-could-not-be-decrypte')}
              </p>
            )}
          </>
        )}
        testingId={testingId}
        showCancel={showForm}
        labels={{
          add: t('webDAVPanel.add-webdav'),
          cancel: t('webDAVPanel.cancel'),
          test: t('webDAVPanel.test-connection'),
          edit: t('webDAVPanel.edit'),
          delete: t('webDAVPanel.delete'),
        }}
        emptyState={{
          icon: <Cloud className="size-10 text-tertiary stroke-[1.5]" aria-hidden="true" />,
          title: t('webDAVPanel.no-webdav-services-configured-yet'),
          description: t('webDAVPanel.click-the-button-above-to-add-webdav-configurati'),
        }}
        onAdd={handleAdd}
        onCancel={handleClose}
        onTest={handleTest}
        onEdit={handleEdit}
        onDelete={async (config) => {
          const confirmed = await confirm(
            t('webDAVPanel.delete-webdav-configuration'),
            t('webDAVPanel.this-action-cannot-be-undone'),
            { type: 'danger', confirmText: t('webDAVPanel.delete') },
          );
          if (confirmed) {
            deleteWebDAVConfig(config.id);
          }
        }}
      />

      <Modal
        isOpen={showForm}
        onClose={handleClose}
        onCloseAutoFocus={handleCloseAutoFocus}
        title={
          editingId
            ? t('webDAVPanel.edit-webdav-configuration')
            : t('webDAVPanel.add-webdav-configuration')
        }
        maxWidth="max-w-2xl"
        scrollable
        hasUnsavedChanges={isFormDirty}
        closeDisabled={isTestingModal}
        footer={({ requestClose }) => (
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="md"
              onClick={requestClose}
              disabled={isTestingModal}
            >
              <X className="size-4" />
              <span>{t('webDAVPanel.cancel')}</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="md"
              onClick={() => void handleTestDraft()}
              disabled={isTestingModal}
            >
              {testingForm ? (
                <RefreshCw className="size-4 animate-spin" />
              ) : (
                <Plug className="size-4" />
              )}
              <span>{t('webDAVPanel.test-connection')}</span>
            </Button>
            <Button
              type="button"
              variant="primary"
              size="md"
              onClick={handleSave}
              disabled={isTestingModal}
            >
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
              <PasswordInput
                {...fieldProps}
                ref={validation.registerField('password')}
                autoComplete="new-password"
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

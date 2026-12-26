import React, { useEffect, useState } from 'react';
import { LoaderCircle, Pencil, Plus, Trash2 } from 'lucide-react';
import { TranslateFn } from '../../i18n/useT';
import { useDialog } from '../../hooks/useDialog';
import { useFormValidation } from '../../hooks/useFormValidation';
import { pluginMarketplaceService } from '../../services/pluginMarketplaceService';
import { useUserFacingError } from '../../utils/userFacingError';
import type { MarketplaceSourceEntry, MarketplaceState } from '../../plugins/types';
import { Button } from '../ui/button';
import { FormField } from '../ui/form-field';
import { Input } from '../ui/input';
import { Modal } from '../Modal';
import { SettingsCard, SettingsDivider } from './SettingsPrimitives';

interface PluginSourcesDialogProps {
  isOpen: boolean;
  onClose: () => void;
  t: TranslateFn;
  entries: MarketplaceSourceEntry[];
  /** 源增删改成功后把主进程返回的最新状态交给父级（父级据此刷新插件列表）。 */
  onChanged: (state: MarketplaceState) => void;
}

interface EditingSource {
  /** null 表示新增；否则是编辑中的源 id。 */
  id: string | null;
  url: string;
  name: string;
}

// 宽松预检：只拦明显的非 GitHub 地址；完整形态校验（含 tree 解析）由主进程负责。
const GITHUB_URL_PATTERN = /^https:\/\/github\.com\/[^\s/]+\/[^\s/]+(?:\/[^\s]+)?\/?$/i;

/**
 * 插件源管理弹窗：源是 GitHub 仓库目录，增删改后主进程会立即重新遍历。
 */
export const PluginSourcesDialog: React.FC<PluginSourcesDialogProps> = ({
  isOpen,
  onClose,
  t,
  entries,
  onChanged,
}) => {
  const { confirm, toast } = useDialog();
  const resolveError = useUserFacingError();
  const [editing, setEditing] = useState<EditingSource | null>(null);
  const [busy, setBusy] = useState(false);
  const validation = useFormValidation<'url'>();
  const { clearAllErrors } = validation;

  useEffect(() => {
    if (!isOpen) {
      setEditing(null);
      clearAllErrors();
    }
  }, [clearAllErrors, isOpen]);

  const hasUnsavedChanges = (() => {
    if (!editing) return false;
    if (editing.id === null) {
      return editing.url.trim().length > 0 || editing.name.trim().length > 0;
    }
    const original = entries.find((entry) => entry.source.id === editing.id);
    if (!original) return editing.url.trim().length > 0 || editing.name.trim().length > 0;
    return editing.url !== original.source.url || editing.name !== (original.source.name ?? '');
  })();

  const startAdd = () => {
    clearAllErrors();
    setEditing({ id: null, url: '', name: '' });
  };

  const startEdit = (entry: MarketplaceSourceEntry) => {
    clearAllErrors();
    setEditing({ id: entry.source.id, url: entry.source.url, name: entry.source.name ?? '' });
  };

  const submit = async () => {
    if (!editing) return;
    const url = editing.url.trim();
    if (!url || !GITHUB_URL_PATTERN.test(url)) {
      validation.setFieldError('url', t('pluginSettingsPanel.sources-url-invalid'));
      return;
    }
    setBusy(true);
    clearAllErrors();
    try {
      const name = editing.name.trim();
      const result = editing.id
        ? await pluginMarketplaceService.updateSource({
            id: editing.id,
            url,
            ...(name ? { name } : { name: '' }),
          })
        : await pluginMarketplaceService.addSource({
            url,
            ...(name ? { name } : {}),
          });
      if (!result.success) {
        validation.setFieldError(
          'url',
          resolveError(result.error, {
            domain: 'plugin',
            fallback: t('pluginSettingsPanel.sources-save-failed'),
          }),
        );
        return;
      }
      onChanged(result.state);
      setEditing(null);
      toast(t('pluginSettingsPanel.sources-saved'), 'success');
    } catch (error) {
      validation.setFieldError(
        'url',
        resolveError(error, {
          domain: 'plugin',
          fallback: t('pluginSettingsPanel.sources-save-failed'),
        }),
      );
    } finally {
      setBusy(false);
    }
  };

  const remove = async (entry: MarketplaceSourceEntry) => {
    const sourceLabel = entry.source.name ?? entry.source.url;
    const approved = await confirm(
      t('pluginSettingsPanel.sources-remove-title'),
      t('pluginSettingsPanel.sources-remove-message-v1', { v1: sourceLabel }),
      { confirmText: t('pluginSettingsPanel.sources-remove-confirm'), type: 'danger' },
    );
    if (!approved) return;
    setBusy(true);
    try {
      const result = await pluginMarketplaceService.removeSource({ id: entry.source.id });
      if (result.success) {
        onChanged(result.state);
        toast(t('pluginSettingsPanel.sources-removed'), 'success');
      } else {
        toast(
          resolveError(result.error, {
            domain: 'plugin',
            fallback: t('pluginSettingsPanel.sources-remove-failed'),
          }),
          'error',
        );
      }
    } catch (error) {
      toast(
        resolveError(error, {
          domain: 'plugin',
          fallback: t('pluginSettingsPanel.sources-remove-failed'),
        }),
        'error',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={t('pluginSettingsPanel.sources-title')}
      maxWidth="max-w-2xl"
      scrollable
      hasUnsavedChanges={hasUnsavedChanges}
      closeDisabled={busy}
    >
      <p className="text-label text-secondary">{t('pluginSettingsPanel.sources-description')}</p>

      {editing === null ? (
        <div className="mt-3.5">
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={startAdd}
            disabled={busy}
            data-testid="plugin-sources-add"
          >
            <Plus className="size-3.5" />
            <span>{t('pluginSettingsPanel.sources-add')}</span>
          </Button>
        </div>
      ) : null}

      {editing !== null ? (
        <SettingsCard className="mt-3.5 p-3.5">
          <form
            className="space-y-3"
            data-testid="plugin-sources-form"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <div>
              <label
                htmlFor="plugin-source-name"
                className="mb-1.5 block text-label font-medium text-foreground"
              >
                {t('pluginSettingsPanel.sources-name')}
              </label>
              <Input
                id="plugin-source-name"
                value={editing.name}
                onChange={(event) => setEditing({ ...editing, name: event.target.value })}
                placeholder={t('pluginSettingsPanel.sources-name-placeholder')}
                maxLength={200}
              />
            </div>
            <FormField
              id="plugin-source-url"
              label={t('pluginSettingsPanel.sources-url')}
              required
              hint={t('pluginSettingsPanel.sources-url-hint')}
              error={validation.errors.url}
            >
              {(fieldProps) => (
                <Input
                  {...fieldProps}
                  ref={validation.registerField('url')}
                  value={editing.url}
                  onChange={(event) => {
                    validation.clearError('url');
                    setEditing({ ...editing, url: event.target.value });
                  }}
                  placeholder={t('pluginSettingsPanel.sources-url-placeholder')}
                  className="font-mono text-mono-ui"
                  maxLength={2048}
                />
              )}
            </FormField>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  clearAllErrors();
                  setEditing(null);
                }}
                disabled={busy}
              >
                {t('pluginSettingsPanel.cancel')}
              </Button>
              <Button type="submit" variant="primary" size="sm" disabled={busy}>
                {busy && <LoaderCircle className="size-3.5 animate-spin" />}
                <span>{t('pluginSettingsPanel.sources-save')}</span>
              </Button>
            </div>
          </form>
        </SettingsCard>
      ) : null}

      <div className="mt-4" data-testid="plugin-sources-list">
        {entries.length === 0 ? (
          <SettingsCard className="px-6 py-8 text-center text-label-sm text-secondary">
            {t('pluginSettingsPanel.sources-empty')}
          </SettingsCard>
        ) : (
          <SettingsCard>
            {entries.map((entry, index) => (
              <React.Fragment key={entry.source.id}>
                {index > 0 && <SettingsDivider />}
                <div
                  className="flex min-h-13 items-center justify-between gap-3 px-3.5 py-2.5"
                  data-testid={`plugin-source-${entry.source.id}`}
                >
                  <div className="min-w-0">
                    <p className="truncate text-label font-medium text-foreground">
                      {entry.source.name ?? entry.source.url}
                    </p>
                    <p className="truncate font-mono text-mono-ui text-secondary">
                      {entry.source.url}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      disabled={busy}
                      aria-label={t('pluginSettingsPanel.sources-edit-source-v1', {
                        v1: entry.source.name ?? entry.source.url,
                      })}
                      onClick={() => startEdit(entry)}
                    >
                      <Pencil className="size-3.5 text-secondary" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      disabled={busy}
                      aria-label={t('pluginSettingsPanel.sources-remove-source-v1', {
                        v1: entry.source.name ?? entry.source.url,
                      })}
                      onClick={() => void remove(entry)}
                      className="text-destructive hover:bg-destructive-tint hover:text-destructive"
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                </div>
              </React.Fragment>
            ))}
          </SettingsCard>
        )}
      </div>
    </Modal>
  );
};

export default PluginSourcesDialog;

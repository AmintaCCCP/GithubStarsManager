import { TranslateFn } from '../../i18n/useT';
import React, { useEffect, useState, useSyncExternalStore } from 'react';
import {
  TriangleAlert,
  Copy,
  FolderPlus,
  LoaderCircle,
  Palette,
  Plug,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { useDialog } from '../../hooks/useDialog';
import { useFormValidation } from '../../hooks/useFormValidation';
import { pluginClient } from '../../plugins/pluginClient';
import { pluginRegistry } from '../../plugins/pluginRegistry';
import { PluginIcon } from '../../plugins/pluginIcons';
import {
  describePluginPermission,
  getPluginPermissionBadgeClasses,
  sortPluginPermissionsByRisk,
} from '../../plugins/pluginPermissions';
import { useUserFacingError } from '../../utils/userFacingError';
import { PluginPageViewer } from '../PluginPageViewer';
import { PluginIconPickerDialog } from './PluginIconPickerDialog';
import { PluginMarketplaceDialog } from './PluginMarketplaceDialog';
import { PluginRegistrySection } from './PluginRegistrySection';
import { PluginUninstallDialog } from './PluginUninstallDialog';
import { usePluginLifecycleActions } from './usePluginLifecycleActions';
import type { InstalledPlugin } from '../../plugins/types';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { FormField } from '../ui/form-field';
import { IconTooltipButton } from '../ui/icon-tooltip';
import { Input } from '../ui/input';
import { PluginListSkeleton } from '../ui/skeleton';
import { Switch } from '../ui/switch';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../ui/tooltip';
import {
  SettingsCard,
  SettingsDisclosure,
  SettingsDivider,
  SettingsNotice,
  SettingsPageStack,
  SettingsSection,
} from './SettingsPrimitives';
import { useSettingsDirtyGuard } from './SettingsDirtyContext';

function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

interface PluginSettingsPanelProps {
  t: TranslateFn;
}

export const PluginSettingsPanel: React.FC<PluginSettingsPanelProps> = ({ t }) => {
  const snapshot = useSyncExternalStore(
    pluginRegistry.subscribe,
    pluginRegistry.getSnapshot,
    pluginRegistry.getSnapshot,
  );
  const { toast } = useDialog();
  const resolveError = useUserFacingError();
  const { busyPluginId, uninstallTarget, setUninstallTarget, enable, disable, confirmUninstall } =
    usePluginLifecycleActions(t);
  const [loading, setLoading] = useState(true);
  const [selectedPage, setSelectedPage] = useState<{ pluginId: string; pageId: string } | null>(
    null,
  );
  const [iconPickerTarget, setIconPickerTarget] = useState<InstalledPlugin | null>(null);
  const [marketplaceOpen, setMarketplaceOpen] = useState(false);
  const [marketplaceReloadSignal, setMarketplaceReloadSignal] = useState(0);
  const [savedSearchEndpoint, setSavedSearchEndpoint] = useState('');
  const [searchEndpoint, setSearchEndpoint] = useState('');
  const [isSavingSearchEndpoint, setIsSavingSearchEndpoint] = useState(false);
  const validation = useFormValidation<'searchEndpoint'>();

  const copyTechnicalDetails = async (details: string) => {
    try {
      await navigator.clipboard.writeText(details);
      toast(t('plugins:pluginSettingsPanel.technical-details-copied'), 'success');
    } catch {
      toast(t('plugins:pluginSettingsPanel.technical-details-copy-failed'), 'error');
    }
  };

  const refresh = async () => {
    setLoading(true);
    try {
      await pluginRegistry.refresh();
    } catch (error) {
      toast(
        resolveError(error, {
          domain: 'plugin',
          fallback: t('pluginSettingsPanel.failed-to-load-plugins'),
        }),
        'error',
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
    void pluginClient
      .getSearchEndpoint()
      .then((result) => {
        const endpoint = result.endpoint ?? '';
        setSavedSearchEndpoint(endpoint);
        setSearchEndpoint(endpoint);
      })
      .catch(() => {
        toast(t('pluginSettingsPanel.failed-to-load-search-service-settings'), 'error');
      });
    // The registry is the source of truth; refresh only when this panel mounts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveSearchEndpoint = async (): Promise<boolean> => {
    if (isSavingSearchEndpoint) return false;
    validation.clearAllErrors();
    const trimmed = searchEndpoint.trim();
    if (trimmed && !isValidHttpUrl(trimmed)) {
      validation.setFieldError('searchEndpoint', t('pluginSettingsPanel.search-endpoint-invalid'));
      return false;
    }
    setIsSavingSearchEndpoint(true);
    try {
      const result = await pluginClient.configureWebSearch(trimmed || null);
      if (!result.success) {
        validation.setFieldError(
          'searchEndpoint',
          resolveError(result.error, {
            domain: 'plugin',
            fallback: t('pluginSettingsPanel.failed-to-save-search-service-settings'),
          }),
        );
        return false;
      }
      setSavedSearchEndpoint(trimmed);
      setSearchEndpoint(trimmed);
      toast(t('pluginSettingsPanel.search-service-settings-saved'), 'success');
      return true;
    } catch (error) {
      validation.setFieldError(
        'searchEndpoint',
        resolveError(error, {
          domain: 'plugin',
          fallback: t('pluginSettingsPanel.failed-to-save-search-service-settings'),
        }),
      );
      return false;
    } finally {
      setIsSavingSearchEndpoint(false);
    }
  };

  const isSearchEndpointDirty =
    pluginClient.isSupported() && searchEndpoint.trim() !== savedSearchEndpoint.trim();

  useSettingsDirtyGuard({
    isDirty: isSearchEndpointDirty,
    onSave: saveSearchEndpoint,
    onDiscard: () => {
      setSearchEndpoint(savedSearchEndpoint);
      validation.clearAllErrors();
    },
  });

  const install = async () => {
    setLoading(true);
    try {
      const result = await pluginRegistry.installFromDirectory();
      if (!result.success && !result.canceled) {
        toast(
          resolveError(result.error, {
            domain: 'plugin',
            fallback: t('pluginSettingsPanel.plugin-installation-failed'),
          }),
          'error',
        );
      } else if (result.success) {
        toast(t('pluginSettingsPanel.plugin-installed-review-permissions-before-enabl'), 'success');
      }
    } catch (error) {
      toast(
        resolveError(error, {
          domain: 'plugin',
          fallback: t('pluginSettingsPanel.plugin-installation-failed'),
        }),
        'error',
      );
    } finally {
      setLoading(false);
    }
  };

  if (!pluginClient.isSupported()) {
    return (
      <SettingsNotice tone="neutral">
        {t('pluginSettingsPanel.the-plugin-system-is-currently-available-only-in')}
      </SettingsNotice>
    );
  }

  const pagePlugin = snapshot.plugins.find(
    (plugin) => plugin.manifest.id === selectedPage?.pluginId,
  );

  const page = pagePlugin?.manifest.contributes.pages?.find(
    (item) => item.id === selectedPage?.pageId,
  );
  if (selectedPage && pagePlugin && page) {
    return (
      <PluginPageViewer
        key={`${pagePlugin.manifest.id}:${page.id}`}
        pluginId={pagePlugin.manifest.id}
        pluginName={pagePlugin.manifest.name}
        pageId={page.id}
        pageTitle={page.title}
        onClose={() => setSelectedPage(null)}
        t={t}
      />
    );
  }

  return (
    <SettingsPageStack>
      <SettingsSection title={t('pluginSettingsPanel.plugin-web-search-service-searxng')}>
        <SettingsCard className="space-y-3 p-3.5">
          <FormField
            id="plugin-search-endpoint"
            label={t('pluginSettingsPanel.plugin-web-search-service-searxng')}
            hint={t('pluginSettingsPanel.enter-a-trusted-https-instance-url-with-json-out')}
            error={validation.errors.searchEndpoint}
          >
            {(fieldProps) => (
              <div className="flex flex-wrap gap-2">
                <Input
                  {...fieldProps}
                  ref={validation.registerField('searchEndpoint')}
                  type="url"
                  value={searchEndpoint}
                  onChange={(event) => {
                    validation.clearError('searchEndpoint');
                    setSearchEndpoint(event.target.value);
                  }}
                  placeholder="https://search.example.com"
                  className="min-w-[240px] flex-1"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  disabled={isSavingSearchEndpoint || !isSearchEndpointDirty}
                  onClick={() => void saveSearchEndpoint()}
                >
                  {isSavingSearchEndpoint && <LoaderCircle className="size-3.5 animate-spin" />}
                  <span>{t('pluginSettingsPanel.save-search-service')}</span>
                </Button>
              </div>
            )}
          </FormField>
        </SettingsCard>
      </SettingsSection>

      <PluginRegistrySection
        t={t}
        onOpenMarketplace={() => setMarketplaceOpen(true)}
        reloadSignal={marketplaceReloadSignal}
      />

      <SettingsSection
        title={t('pluginSettingsPanel.local-plugins')}
        description={t('pluginSettingsPanel.plugins-load-from-the-app-data-plugins-folder-an')}
        actions={
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => void install()}
              disabled={loading}
            >
              <FolderPlus className="size-3.5" />
              <span>{t('pluginSettingsPanel.install-local-plugin')}</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void refresh()}
              disabled={loading}
            >
              <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>{t('pluginSettingsPanel.refresh')}</span>
            </Button>
          </div>
        }
      >
        <SettingsNotice tone="warning" live={false} icon={<ShieldAlert />}>
          {t('pluginSettingsPanel.local-plugins-with-worker-js-are-trusted-code-pa')}
        </SettingsNotice>

        {loading && snapshot.plugins.length === 0 ? (
          <PluginListSkeleton label={t('pluginSettingsPanel.scanning-plugins')} />
        ) : snapshot.plugins.length === 0 ? (
          <SettingsCard className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
            <Plug className="size-9 text-tertiary stroke-[1.5]" aria-hidden="true" />
            <p className="text-label text-secondary">{t('pluginSettingsPanel.no-plugins-found')}</p>
          </SettingsCard>
        ) : (
          <SettingsCard>
            {snapshot.plugins.map((plugin, index) => {
              const busy = busyPluginId === plugin.manifest.id;
              return (
                <React.Fragment key={plugin.manifest.id}>
                  {index > 0 && <SettingsDivider />}
                  <div className="px-3.5 py-3">
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <PluginIcon
                            pluginId={plugin.manifest.id}
                            className="size-4 shrink-0 text-tertiary"
                          />
                          <h4 className="text-label font-medium text-foreground">
                            {plugin.manifest.name}
                          </h4>
                          <span className="text-label-sm text-tertiary tabular-nums">
                            v{plugin.manifest.version}
                          </span>
                          <Badge
                            variant={
                              plugin.status === 'active'
                                ? 'success'
                                : plugin.status === 'error'
                                  ? 'destructive'
                                  : 'secondary'
                            }
                          >
                            {plugin.status === 'active'
                              ? t('pluginSettingsPanel.active')
                              : plugin.status === 'error'
                                ? t('pluginSettingsPanel.error')
                                : t('pluginSettingsPanel.disabled')}
                          </Badge>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => setIconPickerTarget(plugin)}
                            className="text-secondary hover:text-foreground"
                            aria-label={t('pluginSettingsPanel.customize-icon')}
                            title={t('pluginSettingsPanel.customize-icon')}
                          >
                            <Palette className="size-3.5" />
                            <span>{t('pluginSettingsPanel.customize-icon')}</span>
                          </Button>
                        </div>
                        <p className="mt-1 break-all font-mono text-caption text-tertiary">
                          {plugin.manifest.id}
                        </p>
                        {plugin.manifest.description && (
                          <p className="mt-1.5 text-label-sm leading-[18px] text-secondary">
                            {plugin.manifest.description}
                          </p>
                        )}
                        {plugin.manifest.permissions.length > 0 && (
                          <TooltipProvider delayDuration={250}>
                            <div className="mt-2.5 flex flex-wrap gap-1.5">
                              {sortPluginPermissionsByRisk(plugin.manifest.permissions).map(
                                (permission) => {
                                  const info = describePluginPermission(permission, t);
                                  return (
                                    <Tooltip key={permission}>
                                      <TooltipTrigger asChild>
                                        <span
                                          tabIndex={0}
                                          className={`inline-flex cursor-help items-center rounded-xs px-1.5 py-0.5 text-caption font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${getPluginPermissionBadgeClasses(info.risk)}`}
                                        >
                                          {info.label}
                                        </span>
                                      </TooltipTrigger>
                                      <TooltipContent className="flex-col items-start gap-1 py-1.5">
                                        <span className="font-medium text-foreground">
                                          [{info.riskLabel}] {info.label}
                                        </span>
                                        <span className="text-secondary">{info.description}</span>
                                        <span className="font-mono text-caption text-tertiary">
                                          {info.permission}
                                        </span>
                                      </TooltipContent>
                                    </Tooltip>
                                  );
                                },
                              )}
                            </div>
                          </TooltipProvider>
                        )}
                        {plugin.status === 'active' &&
                          plugin.manifest.contributes.pages &&
                          plugin.manifest.contributes.pages.length > 0 && (
                            <div className="mt-2.5 flex flex-wrap gap-2">
                              {plugin.manifest.contributes.pages.map((pageContribution) => (
                                <Button
                                  key={pageContribution.id}
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  onClick={() =>
                                    setSelectedPage({
                                      pluginId: plugin.manifest.id,
                                      pageId: pageContribution.id,
                                    })
                                  }
                                >
                                  {t('pluginSettingsPanel.open-page-named', {
                                    name: pageContribution.title,
                                  })}
                                </Button>
                              ))}
                            </div>
                          )}
                        {plugin.lastError &&
                          (() => {
                            const technicalDetails = `${plugin.lastError.code}: ${plugin.lastError.message}`;
                            return (
                              <div className="mt-2.5 space-y-1.5">
                                <p className="flex items-start gap-2 text-label-sm text-destructive">
                                  <TriangleAlert className="mt-0.5 size-4 shrink-0" />
                                  <span>
                                    {resolveError(plugin.lastError, {
                                      domain: 'plugin',
                                    })}
                                  </span>
                                </p>
                                <SettingsDisclosure
                                  value={`plugin-error-${plugin.manifest.id}`}
                                  title={t('plugins:pluginSettingsPanel.view-technical-details')}
                                  className="rounded-md bg-destructive-tint/40 shadow-none ring-1 ring-destructive/20"
                                  contentClassName="space-y-2 px-3 pb-2.5 pt-0"
                                >
                                  <pre className="whitespace-pre-wrap break-all font-mono text-caption text-secondary">
                                    {technicalDetails}
                                  </pre>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    onClick={() => void copyTechnicalDetails(technicalDetails)}
                                  >
                                    <Copy className="size-3.5" />
                                    <span>
                                      {t('plugins:pluginSettingsPanel.copy-technical-details')}
                                    </span>
                                  </Button>
                                </SettingsDisclosure>
                              </div>
                            );
                          })()}
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {busy && <LoaderCircle className="size-4 animate-spin text-tertiary" />}
                        <Switch
                          checked={plugin.enabled}
                          disabled={busy}
                          aria-label={t('pluginSettingsPanel.enable-v1', {
                            v1: plugin.manifest.name,
                          })}
                          onCheckedChange={(checked) =>
                            void (checked ? enable(plugin) : disable(plugin.manifest.id))
                          }
                        />
                        <IconTooltipButton
                          type="button"
                          variant="ghost"
                          size="icon"
                          disabled={busy}
                          onClick={() => setUninstallTarget(plugin)}
                          label={t('pluginSettingsPanel.uninstall-v1', {
                            v1: plugin.manifest.name,
                          })}
                          className="text-destructive hover:bg-destructive-tint hover:text-destructive"
                        >
                          <Trash2 className="size-4" />
                        </IconTooltipButton>
                      </div>
                    </div>
                  </div>
                </React.Fragment>
              );
            })}
          </SettingsCard>
        )}
      </SettingsSection>

      {snapshot.invalidPlugins.length > 0 && (
        <SettingsSection
          title={
            <span className="text-destructive">{t('pluginSettingsPanel.invalid-plugins')}</span>
          }
        >
          <SettingsCard className="ring-1 ring-destructive/25">
            {snapshot.invalidPlugins.map((plugin, index) => {
              const technicalDetails = `${plugin.directoryName}\n${plugin.code}: ${plugin.message}`;
              return (
                <React.Fragment key={`${plugin.directoryName}:${plugin.code}`}>
                  {index > 0 && <SettingsDivider />}
                  <div className="space-y-1.5 bg-destructive-tint/50 px-3.5 py-2.5 text-label-sm">
                    <p className="font-medium text-foreground">{plugin.directoryName}</p>
                    <p className="text-destructive">
                      {resolveError(
                        { code: plugin.code, message: plugin.message },
                        { domain: 'plugin' },
                      )}
                    </p>
                    <SettingsDisclosure
                      value={`invalid-plugin-${plugin.directoryName}-${index}`}
                      title={t('plugins:pluginSettingsPanel.view-technical-details')}
                      className="rounded-md bg-raised/70 shadow-none ring-1 ring-destructive/20"
                      contentClassName="space-y-2 px-3 pb-2.5 pt-0"
                    >
                      <pre className="whitespace-pre-wrap break-all font-mono text-caption text-secondary">
                        {technicalDetails}
                      </pre>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void copyTechnicalDetails(technicalDetails)}
                      >
                        <Copy className="size-3.5" />
                        <span>{t('plugins:pluginSettingsPanel.copy-technical-details')}</span>
                      </Button>
                    </SettingsDisclosure>
                  </div>
                </React.Fragment>
              );
            })}
          </SettingsCard>
        </SettingsSection>
      )}

      <PluginUninstallDialog
        target={uninstallTarget}
        t={t}
        onClose={() => setUninstallTarget(null)}
        onUninstall={(removePluginData) => void confirmUninstall(removePluginData)}
      />

      <PluginIconPickerDialog
        target={iconPickerTarget}
        t={t}
        onClose={() => setIconPickerTarget(null)}
      />

      <PluginMarketplaceDialog
        isOpen={marketplaceOpen}
        onClose={() => {
          setMarketplaceOpen(false);
          setMarketplaceReloadSignal((signal) => signal + 1);
        }}
        t={t}
      />
    </SettingsPageStack>
  );
};

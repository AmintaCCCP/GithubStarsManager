import { useCallback, useState } from 'react';
import type { TranslateFn } from '../../i18n/useT';
import { useDialog } from '../../hooks/useDialog';
import { pluginRegistry } from '../../plugins/pluginRegistry';
import { buildPluginEnablePrompt } from '../../plugins/pluginEnablePrompt';
import type { InstalledPlugin } from '../../plugins/types';

export function usePluginLifecycleActions(t: TranslateFn) {
  const { confirm, toast } = useDialog();
  const [busyPluginId, setBusyPluginId] = useState<string | null>(null);
  const [uninstallTarget, setUninstallTarget] = useState<InstalledPlugin | null>(null);

  const enable = useCallback(async (plugin: InstalledPlugin) => {
    const prompt = buildPluginEnablePrompt(t, plugin.manifest);
    const approved = await confirm(prompt.title, prompt.message, { confirmText: prompt.confirmText, type: 'warning' });
    if (!approved) return;

    setBusyPluginId(plugin.manifest.id);
    try {
      const result = await pluginRegistry.enable(plugin.manifest.id, plugin.manifest.permissions);
      if (!result.success) toast(result.error.message, 'error');
      else toast(t('pluginSettingsPanel.plugin-enabled'), 'success');
    } catch (error) {
      toast(error instanceof Error ? error.message : t('pluginSettingsPanel.failed-to-enable-plugin'), 'error');
    } finally {
      setBusyPluginId(null);
    }
  }, [confirm, t, toast]);

  const disable = useCallback(async (pluginId: string) => {
    setBusyPluginId(pluginId);
    try {
      const result = await pluginRegistry.disable(pluginId);
      if (!result.success) toast(result.error.message, 'error');
    } catch (error) {
      toast(error instanceof Error ? error.message : t('pluginSettingsPanel.failed-to-disable-plugin'), 'error');
    } finally {
      setBusyPluginId(null);
    }
  }, [t, toast]);

  const confirmUninstall = useCallback(async (removePluginData: boolean) => {
    const target = uninstallTarget;
    setUninstallTarget(null);
    if (!target) return;

    setBusyPluginId(target.manifest.id);
    let result;
    try {
      result = await pluginRegistry.uninstall(target.manifest.id, removePluginData);
    } catch (error) {
      toast(error instanceof Error ? error.message : t('pluginSettingsPanel.plugin-uninstall-failed'), 'error');
      return;
    } finally {
      setBusyPluginId(null);
    }
    if (!result.success) {
      toast(result.error.message, 'error');
      return;
    }
    if (removePluginData && result.dataRemoved === false) {
      toast(t('pluginSettingsPanel.plugin-uninstalled-but-some-data-could-not-be-de'), 'warning');
      return;
    }
    toast(removePluginData
      ? t('pluginSettingsPanel.plugin-uninstalled-and-its-data-was-deleted')
      : t('pluginSettingsPanel.plugin-uninstalled-its-data-was-kept'), 'success');
  }, [t, toast, uninstallTarget]);

  return {
    busyPluginId,
    uninstallTarget,
    setUninstallTarget,
    enable,
    disable,
    confirmUninstall,
  };
}

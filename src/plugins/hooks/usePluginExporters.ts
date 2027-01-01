import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import type { Repository } from '../../types';
import { pluginClient } from '../pluginClient';
import { pluginRegistry } from '../pluginRegistry';

export interface RegisteredPluginExporter {
  id: string;
  title: string;
  fileExtension: string;
  mimeType: string;
  pluginId: string;
  pluginName: string;
  permissions: string[];
}

export function usePluginExporters() {
  const snapshot = useSyncExternalStore(
    pluginRegistry.subscribe,
    pluginRegistry.getSnapshot,
    pluginRegistry.getSnapshot,
  );

  const supported = pluginClient.isSupported();

  useEffect(() => {
    if (supported) void pluginRegistry.ensureLoaded();
  }, [supported]);

  const exporters = useMemo<RegisteredPluginExporter[]>(() => {
    if (!supported) return [];
    return snapshot.plugins.flatMap((plugin) => {
      if (!plugin.enabled || plugin.status !== 'active') return [];
      return (plugin.manifest.contributes.exporters || []).map((exporter) => ({
        ...exporter,
        pluginId: plugin.manifest.id,
        pluginName: plugin.manifest.name,
        permissions: plugin.grantedPermissions ?? plugin.manifest.permissions ?? [],
      }));
    });
  }, [snapshot.plugins, supported]);

  const runExporter = useCallback(
    (
      exporter: RegisteredPluginExporter,
      repositories: Repository[],
      options?: Record<string, boolean | number | string>,
    ) => {
      return pluginClient.runExporter({
        pluginId: exporter.pluginId,
        exporterId: exporter.id,
        repositories,
        ...(options ? { options } : {}),
      });
    },
    [],
  );

  return {
    supported,
    exporters,
    runExporter,
  };
}

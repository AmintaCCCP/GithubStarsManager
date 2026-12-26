import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { Repository } from '../../types';
import {
  BUILTIN_KNOWLEDGE_BASE_EXPORTER_ID,
  BUILTIN_KNOWLEDGE_BASE_PERMISSIONS,
  BUILTIN_KNOWLEDGE_BASE_PLUGIN_ID,
} from '../builtinKnowledgeBaseExporter';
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
  isBuiltin?: boolean;
  supportsMultiFile?: boolean;
}

const BUILTIN_EXPORTERS: RegisteredPluginExporter[] = [
  {
    id: BUILTIN_KNOWLEDGE_BASE_EXPORTER_ID,
    title: 'Obsidian / Markdown Knowledge Base (.md)',
    fileExtension: '.md',
    mimeType: 'text/markdown;charset=utf-8',
    pluginId: BUILTIN_KNOWLEDGE_BASE_PLUGIN_ID,
    pluginName: 'Knowledge Base Exporter',
    permissions: [...BUILTIN_KNOWLEDGE_BASE_PERMISSIONS],
    isBuiltin: true,
    supportsMultiFile: true,
  },
];

export function usePluginExporters() {
  const snapshot = useSyncExternalStore(
    pluginRegistry.subscribe,
    pluginRegistry.getSnapshot,
    pluginRegistry.getSnapshot,
  );

  useEffect(() => {
    if (pluginClient.isSupported()) void pluginRegistry.ensureLoaded();
  }, []);

  const exporters = useMemo<RegisteredPluginExporter[]>(() => {
    const installedExporters: RegisteredPluginExporter[] = snapshot.plugins.flatMap((plugin) => {
      if (!plugin.enabled || plugin.status !== 'active') return [];
      return (plugin.manifest.contributes.exporters || []).map((exporter) => ({
        ...exporter,
        pluginId: plugin.manifest.id,
        pluginName: plugin.manifest.name,
        permissions: plugin.grantedPermissions ?? plugin.manifest.permissions ?? [],
        isBuiltin: false,
        supportsMultiFile: false,
      }));
    });
    return [...BUILTIN_EXPORTERS, ...installedExporters];
  }, [snapshot.plugins]);

  return {
    exporters,
    runExporter(exporter: RegisteredPluginExporter, repositories: Repository[]) {
      return pluginClient.runExporter({
        pluginId: exporter.pluginId,
        exporterId: exporter.id,
        repositories,
      });
    },
  };
}

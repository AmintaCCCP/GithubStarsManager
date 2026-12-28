import { migrationProviderRegistry } from '../../plugins/migrationProviders';
import { BUILTIN_IMPORT_PROVIDERS } from './builtinImporters';
import { BUILTIN_EXPORT_PROVIDERS } from './builtinExporters';

let initialized = false;

/**
 * Registers all built-in import/export providers into the shared migration registry.
 * Idempotent so it can be safely called from hooks, components, or tests.
 */
export function ensureBuiltinMigrationProvidersRegistered(): void {
  if (initialized) return;
  for (const provider of BUILTIN_IMPORT_PROVIDERS) {
    if (!migrationProviderRegistry.getImportProvider(provider.id)) {
      migrationProviderRegistry.registerImportProvider(provider);
    }
  }
  for (const provider of BUILTIN_EXPORT_PROVIDERS) {
    if (!migrationProviderRegistry.getExportProvider(provider.id)) {
      migrationProviderRegistry.registerExportProvider(provider);
    }
  }
  initialized = true;
}

import { useAppStore } from '../store/useAppStore';
import { isElectron } from '../services/electronProxy';
import { logger } from '../services/logger';
import { pluginClient } from './pluginClient';
import { pluginRegistry } from './pluginRegistry';
import { createPluginSnapshotTracker, type PluginSnapshotNeeds } from './pluginSnapshotTracker';
import type { InstalledPlugin } from './types';

const EMPTY_NEEDS: PluginSnapshotNeeds = { repositories: false, releases: false };

let started = false;
let unsubscribeStore: (() => void) | null = null;
let unsubscribeRegistry: (() => void) | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let chain: Promise<void> = Promise.resolve();
let lastNeeds: PluginSnapshotNeeds = EMPTY_NEEDS;
let hasPushedSnapshot = false;
let bridgeGeneration = 0;
const tracker = createPluginSnapshotTracker();

function pluginPermissions(plugin: InstalledPlugin): string[] {
  return plugin.grantedPermissions.length > 0
    ? plugin.grantedPermissions
    : plugin.manifest.permissions;
}

function getSnapshotNeeds(): PluginSnapshotNeeds {
  let repositories = false;
  let releases = false;
  for (const plugin of pluginRegistry.getSnapshot().plugins) {
    if (!plugin.enabled || plugin.status !== 'active') continue;
    const permissions = pluginPermissions(plugin);
    if (
      !repositories &&
      (permissions.includes('repositories:read') ||
        permissions.includes('privateRepositories:read'))
    ) {
      repositories = true;
    }
    if (
      !releases &&
      (permissions.includes('releases:read') || permissions.includes('downloads:create'))
    ) {
      releases = true;
    }
    if (repositories && releases) break;
  }
  return { repositories, releases };
}

function supportsPatch(): boolean {
  return (
    typeof pluginClient.supportsPatchSnapshot === 'function' &&
    pluginClient.supportsPatchSnapshot() &&
    typeof pluginClient.patchSnapshot === 'function'
  );
}

function enqueueSync(needs: PluginSnapshotNeeds): void {
  const generation = bridgeGeneration;
  chain = chain
    .then(async () => {
      if (generation !== bridgeGeneration) return;
      const state = useAppStore.getState();
      const allowPatch = supportsPatch();
      const plan = tracker.planSync({
        repositories: state.repositories,
        releases: state.releases,
        needs,
        allowPatch,
      });

      if (plan.kind === 'noop') return;

      if (plan.kind === 'patch') {
        const result = await pluginClient.patchSnapshot(plan.patch);
        if (generation !== bridgeGeneration) return;
        if (result.success) {
          plan.commit();
          hasPushedSnapshot = needs.repositories || needs.releases;
          return;
        }
        if (result.needsFullSync) {
          tracker.reset();
          const full = tracker.buildFullSync({
            repositories: state.repositories,
            releases: state.releases,
            needs,
          });
          const fallbackResult = await pluginClient.pushSnapshot(full.snapshot);
          if (generation !== bridgeGeneration) return;
          if (!fallbackResult.success) throw new Error(fallbackResult.error.message);
          full.commit();
          hasPushedSnapshot = needs.repositories || needs.releases;
          return;
        }
        throw new Error(result.error.message);
      }

      const result = await pluginClient.pushSnapshot(plan.snapshot);
      if (generation !== bridgeGeneration) return;
      if (!result.success) throw new Error(result.error.message);
      plan.commit();
      hasPushedSnapshot = needs.repositories || needs.releases;
    })
    .catch((error) => {
      logger.warn('plugins.snapshot', 'Failed to update the plugin Host data snapshot', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
}

function cancelPending(): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}

function schedule(): void {
  const needs = getSnapshotNeeds();
  if (!needs.repositories && !needs.releases) {
    cancelPending();
    return;
  }
  cancelPending();
  timer = setTimeout(() => {
    timer = null;
    const currentNeeds = getSnapshotNeeds();
    if (!currentNeeds.repositories && !currentNeeds.releases) return;
    enqueueSync(currentNeeds);
  }, 300);
}

function handleRegistryChange(): void {
  const prevNeeds = lastNeeds;
  const nextNeeds = getSnapshotNeeds();
  lastNeeds = nextNeeds;

  const prevAny = prevNeeds.repositories || prevNeeds.releases;
  const nextAny = nextNeeds.repositories || nextNeeds.releases;

  if (!nextAny) {
    cancelPending();
    if (prevAny || hasPushedSnapshot) {
      enqueueSync(EMPTY_NEEDS);
    }
    return;
  }

  if (
    prevNeeds.repositories !== nextNeeds.repositories ||
    prevNeeds.releases !== nextNeeds.releases
  ) {
    cancelPending();
    enqueueSync(nextNeeds);
  }
}

export function startPluginSnapshotBridge(): void {
  if (started || !isElectron() || !window.electronAPI?.plugins) return;
  started = true;
  bridgeGeneration += 1;
  tracker.reset();
  lastNeeds = getSnapshotNeeds();
  if (lastNeeds.repositories || lastNeeds.releases) {
    enqueueSync(lastNeeds);
  }
  unsubscribeRegistry = pluginRegistry.subscribe(handleRegistryChange);
  unsubscribeStore = useAppStore.subscribe((state, previous) => {
    const repositoriesChanged = state.repositories !== previous.repositories;
    const releasesChanged = state.releases !== previous.releases;
    if (!repositoriesChanged && !releasesChanged) return;
    const needs = getSnapshotNeeds();
    if ((repositoriesChanged && needs.repositories) || (releasesChanged && needs.releases)) {
      schedule();
    }
  });
}

export function stopPluginSnapshotBridge(): void {
  bridgeGeneration += 1;
  cancelPending();
  unsubscribeStore?.();
  unsubscribeStore = null;
  unsubscribeRegistry?.();
  unsubscribeRegistry = null;
  lastNeeds = EMPTY_NEEDS;
  hasPushedSnapshot = false;
  tracker.reset();
  started = false;
}

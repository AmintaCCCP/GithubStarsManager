import { useAppStore } from '../store/useAppStore';
import { isElectron } from '../services/electronProxy';
import { logger } from '../services/logger';
import { pluginClient } from './pluginClient';
import { pluginRegistry } from './pluginRegistry';
import type { InstalledPlugin } from './types';

interface SnapshotNeeds {
  repositories: boolean;
  releases: boolean;
}

const EMPTY_NEEDS: SnapshotNeeds = { repositories: false, releases: false };

let started = false;
let unsubscribeStore: (() => void) | null = null;
let unsubscribeRegistry: (() => void) | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let chain: Promise<void> = Promise.resolve();
let lastNeeds: SnapshotNeeds = EMPTY_NEEDS;
let hasPushedSnapshot = false;

function pluginPermissions(plugin: InstalledPlugin): string[] {
  return plugin.grantedPermissions.length > 0
    ? plugin.grantedPermissions
    : plugin.manifest.permissions;
}

function getSnapshotNeeds(): SnapshotNeeds {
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

function enqueuePush(needs: SnapshotNeeds): void {
  const state = useAppStore.getState();
  const payload = {
    repositories: needs.repositories ? state.repositories : [],
    releases: needs.releases ? state.releases : [],
  };
  hasPushedSnapshot = needs.repositories || needs.releases;
  chain = chain
    .then(async () => {
      const result = await pluginClient.pushSnapshot(payload);
      if (!result.success) throw new Error(result.error.message);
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
    enqueuePush(currentNeeds);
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
      enqueuePush(EMPTY_NEEDS);
    }
    return;
  }

  if (
    prevNeeds.repositories !== nextNeeds.repositories ||
    prevNeeds.releases !== nextNeeds.releases
  ) {
    cancelPending();
    enqueuePush(nextNeeds);
  }
}

export function startPluginSnapshotBridge(): void {
  if (started || !isElectron() || !window.electronAPI?.plugins) return;
  started = true;
  lastNeeds = getSnapshotNeeds();
  if (lastNeeds.repositories || lastNeeds.releases) {
    enqueuePush(lastNeeds);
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
  cancelPending();
  unsubscribeStore?.();
  unsubscribeStore = null;
  unsubscribeRegistry?.();
  unsubscribeRegistry = null;
  lastNeeds = EMPTY_NEEDS;
  hasPushedSnapshot = false;
  started = false;
}

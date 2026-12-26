import { createContext, useContext, useEffect, useRef, useSyncExternalStore } from 'react';

export interface SettingsDirtyRegistration {
  isDirty: boolean;
  onSave?: () => boolean | void | Promise<boolean | void>;
  onDiscard?: () => void;
}

export interface SettingsDirtyContextValue {
  registerDirtyState: (entry: SettingsDirtyRegistration | null) => void;
}

export interface SettingsDirtySnapshot {
  isDirty: boolean;
  tabLabel: string;
  sectionId: string | null;
  hasSave: boolean;
  bypassBeforeUnload: boolean;
}

export interface ConfirmDialogHandle {
  confirm: (
    title: string,
    message: string,
    options?: {
      confirmText?: string;
      cancelText?: string;
      type?: 'danger' | 'warning' | 'info';
      extraActionText?: string;
      onExtraAction?: () => void;
      signal?: AbortSignal;
    },
  ) => Promise<boolean>;
}

export interface RequestLeaveSettingsOptions {
  dialog: ConfirmDialogHandle | null;
  t: (key: string, params?: Record<string, unknown>) => string;
  targetLabel?: string;
  tabLabel?: string;
  signal?: AbortSignal;
  entryOverride?: SettingsDirtyRegistration | null;
  isStillValid?: () => boolean;
  titleOverride?: string;
  messageOverride?: string;
  confirmTextOverride?: string;
  cancelTextOverride?: string;
  extraActionTextOverride?: string;
  dialogType?: 'danger' | 'warning' | 'info';
}

export const SettingsDirtyContext = createContext<SettingsDirtyContextValue | null>(null);

let activeEntry: SettingsDirtyRegistration | null = null;
let activeMeta: { tabLabel: string; sectionId: string | null } = {
  tabLabel: '',
  sectionId: null,
};
let bypassBeforeUnloadFlag = false;
let confirmingLeave = false;

let cachedSnapshot: SettingsDirtySnapshot = {
  isDirty: false,
  tabLabel: '',
  sectionId: null,
  hasSave: false,
  bypassBeforeUnload: false,
};

const listeners = new Set<() => void>();

function emitSnapshotIfChanged(): void {
  const nextIsDirty = Boolean(activeEntry?.isDirty);
  const nextHasSave = Boolean(activeEntry?.onSave);
  if (
    cachedSnapshot.isDirty === nextIsDirty &&
    cachedSnapshot.tabLabel === activeMeta.tabLabel &&
    cachedSnapshot.sectionId === activeMeta.sectionId &&
    cachedSnapshot.hasSave === nextHasSave &&
    cachedSnapshot.bypassBeforeUnload === bypassBeforeUnloadFlag
  ) {
    return;
  }
  cachedSnapshot = {
    isDirty: nextIsDirty,
    tabLabel: activeMeta.tabLabel,
    sectionId: activeMeta.sectionId,
    hasSave: nextHasSave,
    bypassBeforeUnload: bypassBeforeUnloadFlag,
  };
  for (const listener of listeners) {
    listener();
  }
}

function subscribeSettingsDirty(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getSettingsDirtySnapshot(): SettingsDirtySnapshot {
  return cachedSnapshot;
}

export function isConfirmingSettingsLeave(): boolean {
  return confirmingLeave;
}

export function useSettingsDirtyState(): SettingsDirtySnapshot {
  return useSyncExternalStore(
    subscribeSettingsDirty,
    getSettingsDirtySnapshot,
    getSettingsDirtySnapshot,
  );
}

export function setGlobalSettingsDirtyEntry(entry: SettingsDirtyRegistration | null): void {
  activeEntry = entry;
  if (!entry?.isDirty) {
    bypassBeforeUnloadFlag = false;
  }
  emitSnapshotIfChanged();
}

export function setGlobalSettingsDirtyMeta(meta: {
  tabLabel: string;
  sectionId: string | null;
}): void {
  activeMeta = meta;
  emitSnapshotIfChanged();
}

export function setBypassSettingsBeforeUnload(bypass: boolean): void {
  if (bypassBeforeUnloadFlag === bypass) return;
  bypassBeforeUnloadFlag = bypass;
  emitSnapshotIfChanged();
}

/**
 * Shared async leave guard for both SettingsPanel internal transitions and
 * app-shell navigation (Header nav, Web Hash routing, account switch, logout).
 * Returns `true` when navigation/action may proceed, `false` when cancelled or
 * when saving failed validation.
 */
export async function requestLeaveSettingsIfDirty(
  options: RequestLeaveSettingsOptions,
): Promise<boolean> {
  const entry = options.entryOverride !== undefined ? options.entryOverride : activeEntry;
  if (!entry?.isDirty || !options.dialog) {
    return true;
  }

  if (confirmingLeave) {
    return false;
  }

  confirmingLeave = true;
  const chosen: { action: 'discard' | 'save' | 'cancel' } = { action: 'cancel' };

  const resolvedTabLabel =
    options.tabLabel || activeMeta.tabLabel || options.t('settingsPanel.settings');
  const title =
    options.titleOverride ??
    options.t('settingsPanel.unsaved-changes-in', { tab: resolvedTabLabel });
  const message =
    options.messageOverride ??
    (options.targetLabel
      ? options.t('settingsPanel.unsaved-changes-switch-message', { target: options.targetLabel })
      : options.t('modal.unsaved-changes-message'));

  try {
    const confirmed = await options.dialog.confirm(title, message, {
      confirmText: options.confirmTextOverride ?? options.t('modal.discard-changes'),
      cancelText: options.cancelTextOverride ?? options.t('modal.keep-editing'),
      type: options.dialogType ?? 'danger',
      signal: options.signal,
      ...(entry.onSave
        ? {
            extraActionText:
              options.extraActionTextOverride ?? options.t('settingsPanel.save-and-leave'),
            onExtraAction: () => {
              chosen.action = 'save';
            },
          }
        : {}),
    });

    if (confirmed) {
      chosen.action = 'discard';
    }

    if (options.isStillValid && !options.isStillValid()) {
      return false;
    }

    if (chosen.action === 'discard') {
      entry.onDiscard?.();
      if (activeEntry === entry) {
        setGlobalSettingsDirtyEntry(null);
      }
      return true;
    }

    if (chosen.action === 'save' && entry.onSave) {
      const saved = await entry.onSave();
      if (saved !== false && (!options.isStillValid || options.isStillValid())) {
        if (activeEntry === entry) {
          setGlobalSettingsDirtyEntry(null);
        }
        return true;
      }
      return false;
    }

    return false;
  } finally {
    confirmingLeave = false;
  }
}

export function _resetSettingsDirtyRegistryForTests(): void {
  activeEntry = null;
  activeMeta = { tabLabel: '', sectionId: null };
  bypassBeforeUnloadFlag = false;
  confirmingLeave = false;
  emitSnapshotIfChanged();
}

/**
 * Registers the active settings sub-panel's dirty state (and optional save/discard
 * handlers) with the enclosing SettingsPanel so tab switches, app-shell navigation,
 * account switching, logout, and modal close can prompt before losing unsaved drafts.
 */
export function useSettingsDirtyGuard(registration: SettingsDirtyRegistration): void {
  const context = useContext(SettingsDirtyContext);
  const latestRef = useRef<SettingsDirtyRegistration>(registration);
  latestRef.current = registration;

  const isDirty = registration.isDirty;
  const hasSave = Boolean(registration.onSave);
  const hasDiscard = Boolean(registration.onDiscard);

  useEffect(() => {
    if (!context) return;
    context.registerDirtyState({
      isDirty,
      onSave: hasSave ? () => latestRef.current.onSave?.() : undefined,
      onDiscard: hasDiscard ? () => latestRef.current.onDiscard?.() : undefined,
    });
  }, [context, isDirty, hasSave, hasDiscard]);

  useEffect(() => {
    if (!context) return;
    return () => {
      context.registerDirtyState(null);
    };
  }, [context]);
}

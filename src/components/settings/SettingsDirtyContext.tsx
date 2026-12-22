import { createContext, useContext, useEffect, useRef } from 'react';

export interface SettingsDirtyRegistration {
  isDirty: boolean;
  onSave?: () => boolean | void | Promise<boolean | void>;
  onDiscard?: () => void;
}

export interface SettingsDirtyContextValue {
  registerDirtyState: (entry: SettingsDirtyRegistration | null) => void;
}

export const SettingsDirtyContext = createContext<SettingsDirtyContextValue | null>(null);

/**
 * Registers the active settings sub-panel's dirty state (and optional save/discard
 * handlers) with the enclosing SettingsPanel so tab switches and modal close can
 * prompt before unmounting unsaved form drafts.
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

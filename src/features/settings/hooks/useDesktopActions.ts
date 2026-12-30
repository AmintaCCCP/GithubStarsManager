import { useT } from '../../../i18n/useT';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_DESKTOP_PREFS,
  desktopBridge,
  type DesktopPrefs,
  type GlobalQuickSearchStatus,
  type GlobalQuickSearchUpdatePayload,
} from '../../../services/electronProxy';
import { DEFAULT_GLOBAL_QUICK_SEARCH_SHORTCUT } from '../../command-palette/application/shortcutUtils';

export interface DesktopActions {
  supported: boolean;
  prefs: DesktopPrefs;
  quickSearchStatus: GlobalQuickSearchStatus;
  loading: boolean;
  saving: boolean;
  error: string | null;
  toggleAutoLaunch: (enabled: boolean) => Promise<void>;
  toggleCloseToTray: (enabled: boolean) => Promise<void>;
  toggleMinimizeToTray: (enabled: boolean) => Promise<void>;
  toggleGlobalQuickSearch: (enabled: boolean) => Promise<void>;
  setGlobalQuickSearchShortcut: (shortcut: string) => Promise<boolean>;
  resetGlobalQuickSearchShortcut: () => Promise<boolean>;
  toggleClipboardFocusDetect: (enabled: boolean) => Promise<void>;
}

const DEFAULT_QUICK_SEARCH_STATUS: GlobalQuickSearchStatus = {
  enabled: true,
  shortcut: DEFAULT_GLOBAL_QUICK_SEARCH_SHORTCUT,
  registered: false,
  errorCode: null,
};

/**
 * Owns the desktop-client settings (auto-launch + tray + global quick search, #345).
 * Web builds report `supported: false` and the caller hides the section.
 * Optimistic toggles roll back to the last confirmed prefs on IPC failure.
 */
export const useDesktopActions = (): DesktopActions => {
  const t = useT('settings');
  const supported = desktopBridge.isSupported();
  const [prefs, setPrefs] = useState<DesktopPrefs>({ ...DEFAULT_DESKTOP_PREFS });
  const [quickSearchStatus, setQuickSearchStatus] = useState<GlobalQuickSearchStatus>({
    ...DEFAULT_QUICK_SEARCH_STATUS,
  });
  const [loading, setLoading] = useState(supported);
  const [saving, setSaving] = useState(false);
  // Synchronous write lock: `saving` is a render snapshot, so two toggles
  // fired in the same tick would both pass a state check and issue
  // concurrent IPC writes. The ref guards within a single render cycle.
  const savingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const resolveQuickSearchError = useCallback(
    (code?: string, fallback?: string, shortcut?: string): string => {
      if (code === 'shortcut_conflict') {
        return t('useDesktopActions.quick-search-shortcut-conflict', {
          shortcut: shortcut || DEFAULT_GLOBAL_QUICK_SEARCH_SHORTCUT,
        });
      }
      if (code === 'invalid_accelerator') {
        return t('useDesktopActions.quick-search-shortcut-invalid');
      }
      return fallback || t('useDesktopActions.save-failed');
    },
    [t],
  );

  useEffect(() => {
    if (!supported) return;
    let cancelled = false;
    setLoading(true);
    Promise.all([
      desktopBridge.getPrefs(),
      typeof desktopBridge.getGlobalQuickSearchStatus === 'function'
        ? desktopBridge.getGlobalQuickSearchStatus()
        : Promise.resolve({ ...DEFAULT_QUICK_SEARCH_STATUS }),
    ])
      .then(([loaded, status]) => {
        if (!cancelled) {
          setPrefs(loaded);
          setQuickSearchStatus(status);
          if (status.errorCode) {
            setError(resolveQuickSearchError(status.errorCode, undefined, status.shortcut));
          }
        }
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          setError(reason instanceof Error ? reason.message : t('useDesktopActions.load-failed'));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [resolveQuickSearchError, supported, t]);

  const runToggle = useCallback(
    async (
      patch: Partial<DesktopPrefs>,
      apply: (
        enabled: boolean,
      ) => Promise<{ success: boolean; prefs?: DesktopPrefs; error?: string }>,
      enabled: boolean,
    ) => {
      // Serialize IPC writes: a second toggle while one is in flight is dropped,
      // otherwise optimistic states can interleave and the wrong value wins.
      if (savingRef.current) return;
      savingRef.current = true;
      const previous = prefs;
      setPrefs((current) => ({ ...current, ...patch }));
      setError(null);
      setSaving(true);
      try {
        const result = await apply(enabled);
        if (result.success && result.prefs) {
          setPrefs({ ...DEFAULT_DESKTOP_PREFS, ...result.prefs });
        } else {
          setPrefs(previous);
          setError(result.error || t('useDesktopActions.save-failed'));
        }
      } catch (reason: unknown) {
        setPrefs(previous);
        setError(reason instanceof Error ? reason.message : t('useDesktopActions.save-failed'));
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    },
    [prefs, t],
  );

  const updateGlobalQuickSearch = useCallback(
    async (payload: GlobalQuickSearchUpdatePayload): Promise<boolean> => {
      if (savingRef.current) return false;
      savingRef.current = true;
      const previous = prefs;
      setPrefs((current) => ({
        ...current,
        ...(payload.enabled !== undefined ? { globalQuickSearchEnabled: payload.enabled } : {}),
        ...(payload.shortcut !== undefined ? { globalQuickSearchShortcut: payload.shortcut } : {}),
      }));
      setError(null);
      setSaving(true);
      try {
        const result = await desktopBridge.setGlobalQuickSearch(payload);
        if (result.success && result.prefs) {
          setPrefs({ ...DEFAULT_DESKTOP_PREFS, ...result.prefs });
          if (result.status) setQuickSearchStatus(result.status);
          return true;
        }
        setPrefs(result.prefs ? { ...DEFAULT_DESKTOP_PREFS, ...result.prefs } : previous);
        if (result.status) setQuickSearchStatus(result.status);
        setError(
          resolveQuickSearchError(
            result.code,
            result.error,
            payload.shortcut ?? result.status?.shortcut ?? prefs.globalQuickSearchShortcut,
          ),
        );
        return false;
      } catch (reason: unknown) {
        setPrefs(previous);
        setError(reason instanceof Error ? reason.message : t('useDesktopActions.save-failed'));
        return false;
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    },
    [prefs, resolveQuickSearchError, t],
  );

  const toggleAutoLaunch = useCallback(
    (enabled: boolean) =>
      runToggle({ autoLaunch: enabled }, (v) => desktopBridge.setAutoLaunch(v), enabled),
    [runToggle],
  );

  const toggleCloseToTray = useCallback(
    (enabled: boolean) =>
      runToggle({ closeToTray: enabled }, (v) => desktopBridge.setCloseToTray(v), enabled),
    [runToggle],
  );

  const toggleMinimizeToTray = useCallback(
    (enabled: boolean) =>
      runToggle({ minimizeToTray: enabled }, (v) => desktopBridge.setMinimizeToTray(v), enabled),
    [runToggle],
  );

  const toggleGlobalQuickSearch = useCallback(
    async (enabled: boolean) => {
      await updateGlobalQuickSearch({ enabled });
    },
    [updateGlobalQuickSearch],
  );

  const setGlobalQuickSearchShortcut = useCallback(
    (shortcut: string) => updateGlobalQuickSearch({ shortcut }),
    [updateGlobalQuickSearch],
  );

  const resetGlobalQuickSearchShortcut = useCallback(
    () => updateGlobalQuickSearch({ shortcut: DEFAULT_GLOBAL_QUICK_SEARCH_SHORTCUT }),
    [updateGlobalQuickSearch],
  );

  const toggleClipboardFocusDetect = useCallback(
    (enabled: boolean) =>
      runToggle(
        { clipboardFocusDetectEnabled: enabled },
        (v) => desktopBridge.setClipboardFocusDetect(v),
        enabled,
      ),
    [runToggle],
  );

  return {
    supported,
    prefs,
    quickSearchStatus,
    loading,
    saving,
    error,
    toggleAutoLaunch,
    toggleCloseToTray,
    toggleMinimizeToTray,
    toggleGlobalQuickSearch,
    setGlobalQuickSearchShortcut,
    resetGlobalQuickSearchShortcut,
    toggleClipboardFocusDetect,
  };
};

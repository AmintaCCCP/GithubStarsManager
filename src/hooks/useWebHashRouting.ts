import { useEffect, useRef } from 'react';
import { useAppStore } from '../store/useAppStore';
import { isElectron } from '../services/electronProxy';
import {
  getSettingsDirtySnapshot,
  isConfirmingSettingsLeave,
} from '../components/settings/SettingsDirtyContext';
import {
  formatWebHashRoute,
  parseWebHashRoute,
  type AppView,
  type SettingsTabId,
} from '../utils/webHashRoute';

type ParsedWebHashRoute = NonNullable<ReturnType<typeof parseWebHashRoute>>;

export const PENDING_SETTINGS_TAB_KEY = 'gsm:pending-settings-tab';
export const NAVIGATE_SETTINGS_TAB_EVENT = 'gsm:navigate-to-settings-tab';

export interface NavigateSettingsTabEventDetail {
  tab: SettingsTabId;
  fromHash?: boolean;
}

interface UseWebHashRoutingParams {
  hasHydrated: boolean;
  isAuthenticated: boolean;
  currentView: AppView;
  selectedCategory: string;
  confirmLeaveSettings?: (targetView: AppView) => Promise<boolean>;
}

const getCurrentUrlWithHash = (hash: string): string =>
  `${window.location.pathname}${window.location.search}${hash}`;

let lastCommittedHash = '';

/**
 * 在 Web/Docker 全页设置视图下，将当前选中的设置子标签同步到 `#/settings?tab=...`。
 */
export const syncSettingsTabHash = (
  tab: SettingsTabId,
  mode: 'push' | 'replace' = 'push',
): void => {
  if (typeof window === 'undefined' || isElectron()) return;
  const nextHash = formatWebHashRoute({ view: 'settings', settingsTab: tab });
  lastCommittedHash = nextHash;
  if (window.location.hash === nextHash) return;
  if (mode === 'replace') {
    window.history.replaceState(null, '', getCurrentUrlWithHash(nextHash));
  } else {
    window.history.pushState(null, '', getCurrentUrlWithHash(nextHash));
  }
};

/**
 * 读取当前地址栏中的设置子标签（仅非 Electron 环境生效）。
 */
export const readSettingsTabFromHash = (): SettingsTabId | null => {
  if (typeof window === 'undefined' || isElectron()) return null;
  const parsed = parseWebHashRoute(window.location.hash);
  if (parsed?.view !== 'settings') return null;
  return parsed.settingsTab ?? 'general';
};

/**
 * Web/Docker 模式下的轻量 Hash URL 路由同步：
 * - 刷新留页与书签直达（启动恢复时以地址栏有效 Hash 优先）
 * - 视图切换压入浏览器历史栈，支持前进/后退与鼠标侧键
 * - 离开存在未保存更改的设置页时触发统一守卫并在取消时回滚地址栏 Hash
 * - Electron 桌面端完全跳过，不产生副作用
 */
export function useWebHashRouting({
  hasHydrated,
  isAuthenticated,
  currentView,
  selectedCategory,
  confirmLeaveSettings,
}: UseWebHashRoutingParams): void {
  const initializedRef = useRef(false);
  const applyingFromHashRef = useRef(false);
  const confirmLeaveSettingsRef = useRef(confirmLeaveSettings);
  confirmLeaveSettingsRef.current = confirmLeaveSettings;

  // 1. 首次水合且已认证时，从地址栏恢复路由；若地址栏为空则用 replaceState 补全默认 Hash
  useEffect(() => {
    if (!hasHydrated || !isAuthenticated || isElectron()) {
      initializedRef.current = false;
      if (!isAuthenticated) {
        lastCommittedHash = '';
      }
      return;
    }

    if (initializedRef.current) return;
    initializedRef.current = true;

    const parsed = parseWebHashRoute(window.location.hash);
    if (parsed) {
      applyingFromHashRef.current = true;
      const store = useAppStore.getState();
      if (parsed.view !== store.currentView) {
        store.setCurrentView?.(parsed.view);
      }
      if (parsed.view === 'repositories') {
        if (store.similarView?.active) {
          store.exitSimilarView?.();
        }
        const targetCategory = parsed.category ?? 'all';
        if (targetCategory !== store.selectedCategory) {
          store.setSelectedCategory?.(targetCategory);
        }
      } else if (parsed.view === 'settings' && parsed.settingsTab) {
        try {
          sessionStorage.setItem(PENDING_SETTINGS_TAB_KEY, parsed.settingsTab);
        } catch {
          // 忽略受限环境下的 sessionStorage 异常
        }
        window.dispatchEvent(
          new CustomEvent<NavigateSettingsTabEventDetail>(NAVIGATE_SETTINGS_TAB_EVENT, {
            detail: { tab: parsed.settingsTab, fromHash: true },
          }),
        );
      }
      // 派发事件可能已同步改写 hash（例如隐藏网络分区回退到诊断），以派发后的地址栏为准
      // 规范化别名路径（例如 #/repositories -> #/repos），不新增历史记录
      const canonicalHash = formatWebHashRoute(parseWebHashRoute(window.location.hash) ?? parsed);
      if (window.location.hash !== canonicalHash) {
        window.history.replaceState(null, '', getCurrentUrlWithHash(canonicalHash));
      }
      lastCommittedHash = canonicalHash;
      queueMicrotask(() => {
        applyingFromHashRef.current = false;
      });
      return;
    }

    const initialHash = formatWebHashRoute({
      view: currentView,
      category: currentView === 'repositories' ? selectedCategory : undefined,
    });
    if (window.location.hash !== initialHash) {
      window.history.replaceState(null, '', getCurrentUrlWithHash(initialHash));
    }
    lastCommittedHash = initialHash;
  }, [hasHydrated, isAuthenticated, currentView, selectedCategory]);

  // 2. 应用内切换视图或仓库分类时同步写入浏览器历史栈
  useEffect(() => {
    if (!initializedRef.current || !hasHydrated || !isAuthenticated || isElectron()) return;
    if (applyingFromHashRef.current) return;

    const currentParsed = parseWebHashRoute(window.location.hash);
    const preservedSettingsTab =
      currentView === 'settings' && currentParsed?.view === 'settings'
        ? currentParsed.settingsTab
        : undefined;

    const nextHash = formatWebHashRoute({
      view: currentView,
      category: currentView === 'repositories' ? selectedCategory : undefined,
      settingsTab: preservedSettingsTab,
    });

    if (window.location.hash !== nextHash) {
      window.history.pushState(null, '', getCurrentUrlWithHash(nextHash));
    }
    lastCommittedHash = nextHash;
  }, [hasHydrated, isAuthenticated, currentView, selectedCategory]);

  // 3. 监听浏览器前进/后退与手动修改地址栏 Hash
  useEffect(() => {
    if (!hasHydrated || !isAuthenticated || isElectron()) return;
    let isEffectActive = true;
    let pendingLeaveConfirm = false;

    const applyParsedRoute = (parsed: ParsedWebHashRoute) => {
      applyingFromHashRef.current = true;
      const store = useAppStore.getState();

      if (parsed.view !== store.currentView) {
        store.setCurrentView?.(parsed.view);
      }
      if (parsed.view === 'repositories') {
        if (store.similarView?.active) {
          store.exitSimilarView?.();
        }
        const targetCategory = parsed.category ?? 'all';
        if (targetCategory !== store.selectedCategory) {
          store.setSelectedCategory?.(targetCategory);
        }
      } else if (parsed.view === 'settings') {
        const targetTab: SettingsTabId = parsed.settingsTab ?? 'general';
        try {
          sessionStorage.setItem(PENDING_SETTINGS_TAB_KEY, targetTab);
        } catch {
          // 忽略受限环境下的 sessionStorage 异常
        }
        window.dispatchEvent(
          new CustomEvent<NavigateSettingsTabEventDetail>(NAVIGATE_SETTINGS_TAB_EVENT, {
            detail: { tab: targetTab, fromHash: true },
          }),
        );
      } else {
        // 离开设置路由时清理未消费的挂载交接值，避免下次打开设置时误用
        try {
          sessionStorage.removeItem(PENDING_SETTINGS_TAB_KEY);
        } catch {
          // 忽略受限环境下的 sessionStorage 异常
        }
      }

      lastCommittedHash = formatWebHashRoute(parsed);

      queueMicrotask(() => {
        applyingFromHashRef.current = false;
      });
    };

    const syncFromLocation = () => {
      const parsed = parseWebHashRoute(window.location.hash);
      if (!parsed) return;

      const store = useAppStore.getState();
      const isLeavingDirtySettings =
        store.currentView === 'settings' &&
        parsed.view !== 'settings' &&
        getSettingsDirtySnapshot().isDirty &&
        typeof confirmLeaveSettingsRef.current === 'function';

      if (isLeavingDirtySettings) {
        // Ignore duplicate popstate/hashchange events while a leave guard is already open
        // so the address bar isn't rolled back prematurely before the user decides.
        if (pendingLeaveConfirm || isConfirmingSettingsLeave()) {
          return;
        }
        const previousHash =
          lastCommittedHash && parseWebHashRoute(lastCommittedHash)?.view === 'settings'
            ? lastCommittedHash
            : formatWebHashRoute({ view: 'settings' });
        const targetHash = window.location.hash;
        pendingLeaveConfirm = true;
        void (async () => {
          try {
            const allowed = await confirmLeaveSettingsRef.current!(parsed.view);
            if (!isEffectActive) return;
            if (!allowed) {
              if (window.location.hash !== previousHash) {
                window.history.replaceState(null, '', getCurrentUrlWithHash(previousHash));
              }
              return;
            }
            if (window.location.hash !== targetHash) {
              window.history.replaceState(null, '', getCurrentUrlWithHash(targetHash));
            }
            applyParsedRoute(parsed);
          } catch (error) {
            console.error('Failed to confirm leaving settings:', error);
            if (isEffectActive && window.location.hash !== previousHash) {
              window.history.replaceState(null, '', getCurrentUrlWithHash(previousHash));
            }
          } finally {
            pendingLeaveConfirm = false;
          }
        })();
        return;
      }

      applyParsedRoute(parsed);
    };

    window.addEventListener('hashchange', syncFromLocation);
    window.addEventListener('popstate', syncFromLocation);
    return () => {
      isEffectActive = false;
      window.removeEventListener('hashchange', syncFromLocation);
      window.removeEventListener('popstate', syncFromLocation);
    };
  }, [hasHydrated, isAuthenticated]);
}

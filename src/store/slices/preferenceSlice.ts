import type { AppStoreSlice } from '../types';
import { REQUIRED_HEADER_MENU_IDS } from '../schema';
import { normalizeThemeTokens } from '../../utils/themeTokens';
import { normalizeRepositoryCardFields } from '../../utils/repositoryCardFields';
import { normalizeRepositoryCardActions } from '../../utils/repositoryCardActions';

export const createPreferenceSlice: AppStoreSlice<
  Pick<
    import('../types').AppActions,
    | 'setThemeMode'
    | 'setSystemTheme'
    | 'setThemePresetLight'
    | 'setThemePresetDark'
    | 'updateThemeTokens'
    | 'setThemeModeColor'
    | 'setCurrentView'
    | 'setSettingsReturnView'
    | 'setSelectedCategory'
    | 'setLanguage'
    | 'setTranslationEngine'
    | 'setAutoTranslateRepoDescription'
    | 'setReadmeModalOpen'
    | 'setHeaderMenuConfig'
    | 'setHasHydrated'
    | 'setUpdateNotification'
    | 'dismissUpdateNotification'
    | 'setAutoUpdateCheckEnabled'
    | 'setUpdatePromptDismissedVersion'
    | 'setAnalysisProgress'
    | 'setProxyConfig'
    | 'setRouteMode'
    | 'setRpcDownloadConfig'
    | 'setRepositoryViewMode'
    | 'setRepositoryCardField'
    | 'setRepositoryCardActions'
    | 'setPluginCustomIcon'
    | 'setReleaseViewMode'
    | 'setReleaseShowMode'
    | 'setReleaseLatestMode'
    | 'toggleReleaseSelectedFilter'
    | 'clearReleaseSelectedFilters'
    | 'setReleaseSearchQuery'
    | 'toggleReleaseExpandedRepository'
    | 'setReleaseIsRefreshing'
    | 'setIncludePreRelease'
    | 'setIncludeKeysInBackup'
  >
> = (set) => ({
  // UI actions
  setThemeMode: (themeMode) => set({ themeMode }),
  setSystemTheme: (systemTheme) => set({ systemTheme }),
  setThemePresetLight: (themePresetLight) => set({ themePresetLight }),
  setThemePresetDark: (themePresetDark) => set({ themePresetDark }),
  // Theme token 只存声明式偏好；写 CSS 变量的副作用在 App 的 effect 里。
  // 合并当前值后再 normalize，调用方传局部即可，脏值也进不了根节点。
  updateThemeTokens: (patch) =>
    set((state) => {
      const current = normalizeThemeTokens(state.themeTokens);
      const mergedColors = patch.colors
        ? {
            light: patch.colors.light
              ? { ...current.colors.light, ...patch.colors.light }
              : { ...current.colors.light },
            dark: patch.colors.dark
              ? { ...current.colors.dark, ...patch.colors.dark }
              : { ...current.colors.dark },
          }
        : current.colors;
      return {
        themeTokens: normalizeThemeTokens({
          ...current,
          ...patch,
          colors: mergedColors,
        }),
      };
    }),
  setThemeModeColor: (mode, key, color) =>
    set((state) => {
      const current = normalizeThemeTokens(state.themeTokens);
      return {
        themeTokens: normalizeThemeTokens({
          ...current,
          colors: {
            ...current.colors,
            [mode]: { ...current.colors[mode], [key]: color },
          },
        }),
      };
    }),
  setCurrentView: (currentView) =>
    set((state) => ({
      currentView,
      settingsReturnView: currentView === 'settings' ? state.settingsReturnView : null,
    })),
  setSettingsReturnView: (settingsReturnView) => set({ settingsReturnView }),
  setSelectedCategory: (selectedCategory) => set({ selectedCategory }),
  setLanguage: (language) => set({ language }),
  setTranslationEngine: (translationEngine) => set({ translationEngine }),
  setAutoTranslateRepoDescription: (autoTranslateRepoDescription) =>
    set({ autoTranslateRepoDescription }),
  setReadmeModalOpen: (readmeModalOpen) => set({ readmeModalOpen }),
  setHeaderMenuConfig: (config) =>
    set({
      headerMenuConfig: config.map((item) =>
        REQUIRED_HEADER_MENU_IDS.has(item.id) ? { ...item, visible: true } : item,
      ),
    }),

  // Hydration state
  setHasHydrated: (hasHydrated) => set({ hasHydrated }),

  // Update actions
  setUpdateNotification: (notification) => set({ updateNotification: notification }),
  dismissUpdateNotification: () =>
    set((state) => ({
      updateNotification: state.updateNotification
        ? { ...state.updateNotification, dismissed: true }
        : null,
    })),
  setAutoUpdateCheckEnabled: (autoUpdateCheckEnabled) => set({ autoUpdateCheckEnabled }),
  setUpdatePromptDismissedVersion: (updatePromptDismissedVersion) =>
    set((state) => ({
      updatePromptDismissedVersion,
      updateNotification:
        updatePromptDismissedVersion &&
        state.updateNotification?.version === updatePromptDismissedVersion
          ? { ...state.updateNotification, dismissed: true }
          : state.updateNotification,
    })),
  setAnalysisProgress: (newProgress) => set({ analysisProgress: newProgress }),
  setProxyConfig: (updates) =>
    set((state) => ({
      proxyConfig: { ...state.proxyConfig, ...updates },
    })),
  setRouteMode: (routeMode) => set({ routeMode }),
  setRpcDownloadConfig: (updates) =>
    set((state) => ({
      rpcDownloadConfig: { ...state.rpcDownloadConfig, ...updates },
    })),

  // Repository list view actions
  // 卡片字段开关：合并当前值后 normalize，缺失字段自动按默认处理
  setRepositoryCardField: (id, visible) =>
    set((state) => ({
      repositoryCardFields: normalizeRepositoryCardFields({
        ...state.repositoryCardFields,
        [id]: visible,
      }),
    })),
  setRepositoryCardActions: (actions) =>
    set({ repositoryCardActions: normalizeRepositoryCardActions(actions) }),
  setPluginCustomIcon: (pluginId, icon) =>
    set((state) => {
      const next = { ...state.pluginCustomIcons };
      if (!icon) {
        delete next[pluginId];
      } else {
        next[pluginId] = icon;
      }
      return { pluginCustomIcons: next };
    }),
  setRepositoryViewMode: (repositoryViewMode) => set({ repositoryViewMode }),

  // Release Timeline View actions
  setReleaseViewMode: (releaseViewMode) => set({ releaseViewMode }),
  setReleaseShowMode: (releaseShowMode) => set({ releaseShowMode }),
  setReleaseLatestMode: (releaseLatestMode) => set({ releaseLatestMode }),
  toggleReleaseSelectedFilter: (filterId) =>
    set((state) => ({
      releaseSelectedFilters: state.releaseSelectedFilters.includes(filterId)
        ? state.releaseSelectedFilters.filter((id) => id !== filterId)
        : [...state.releaseSelectedFilters, filterId],
    })),
  clearReleaseSelectedFilters: () => set({ releaseSelectedFilters: [] }),
  setReleaseSearchQuery: (releaseSearchQuery) => set({ releaseSearchQuery }),
  toggleReleaseExpandedRepository: (repoId) =>
    set((state) => {
      const newSet = new Set(state.releaseExpandedRepositories);
      if (newSet.has(repoId)) {
        newSet.delete(repoId);
      } else {
        newSet.add(repoId);
      }
      return { releaseExpandedRepositories: newSet };
    }),
  setReleaseIsRefreshing: (releaseIsRefreshing) => set({ releaseIsRefreshing }),
  setIncludePreRelease: (includePreRelease) => set({ includePreRelease }),
  setIncludeKeysInBackup: (includeKeysInBackup) => set({ includeKeysInBackup }),
});

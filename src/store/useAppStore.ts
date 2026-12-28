import { create } from 'zustand';
import { persist, type PersistOptions } from 'zustand/middleware';
import { createInitialState } from './initialState';
import { appPersistenceOptions } from './persistence/options';
import { createAuthSlice } from './slices/authSlice';
import { createCategorySlice } from './slices/categorySlice';
import { createConfigurationSlice } from './slices/configurationSlice';
import { createDiscoverySlice } from './slices/discoverySlice';
import { createGistSlice } from './slices/gistSlice';
import { createPreferenceSlice } from './slices/preferenceSlice';
import { createLocalWorkspaceSlice } from './slices/localWorkspaceSlice';
import { createRepositorySlice, type StarSyncProgress } from './slices/repositorySlice';
import { createTimelineSlice } from './slices/timelineSlice';
import type { PersistedAppState } from './schema';
import type { AppStoreGet, AppStoreSet, AppStoreState } from './types';

export type { StarSyncProgress } from './slices/repositorySlice';
export {
  getAllCategories,
  getOrderedCategories,
  sortCategoriesByName,
  sortCategoriesByOrder,
} from './helpers/categoryHelpers';
export { normalizePersistedState } from './normalizers/persistedState';
export {
  defaultCategories,
  defaultMcpConfig,
  isKnownEmbeddingFormatVersion,
  LEGACY_EMBEDDING_FORMAT_VERSION,
} from './schema';

export type AppStoreWithSyncProgress = AppStoreState & {
  starSyncProgress: StarSyncProgress | null;
  setStarSyncProgress: (progress: StarSyncProgress | null) => void;
  resetSearchFiltersAndSmartView: () => void;
};

/**
 * The application has exactly one Zustand Store and one persistence shell.
 * Domain slices only contribute state actions; hydration and persistence remain
 * centralized here through appPersistenceOptions.
 */
export const useAppStore = create<AppStoreWithSyncProgress>()(
  persist(
    (set, get) => {
      const baseSet = set as unknown as AppStoreSet;
      const baseGet = get as unknown as AppStoreGet;
      const repositorySlice = createRepositorySlice(baseSet, baseGet) as ReturnType<
        typeof createRepositorySlice
      > & {
        resetSearchFiltersAndSmartView: () => void;
      };
      return {
        ...createInitialState(),
        ...createAuthSlice(baseSet, baseGet),
        ...repositorySlice,
        ...createGistSlice(baseSet, baseGet),
        ...createConfigurationSlice(baseSet, baseGet),
        ...createTimelineSlice(baseSet, baseGet),
        ...createCategorySlice(baseSet, baseGet),
        ...createPreferenceSlice(baseSet, baseGet),
        ...createLocalWorkspaceSlice(baseSet, baseGet),
        ...createDiscoverySlice(baseSet, baseGet),
      };
    },
    appPersistenceOptions as unknown as PersistOptions<AppStoreWithSyncProgress, PersistedAppState>,
  ),
);

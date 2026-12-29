import { create } from 'zustand';
import type { FollowingRadarSortBy, FollowingRadarWindowDays } from '../../../types';

interface FollowingRadarPrefsState {
  windowDays: FollowingRadarWindowDays;
  sortBy: FollowingRadarSortBy;
  followedCount: number;
  syncedAt: string | null;
  budgetExhausted: boolean;
  setWindowDays: (days: FollowingRadarWindowDays) => void;
  setSortBy: (sortBy: FollowingRadarSortBy) => void;
  setSyncMeta: (meta: {
    followedCount: number;
    syncedAt: string | null;
    budgetExhausted: boolean;
  }) => void;
  resetMeta: () => void;
}

export const useFollowingRadarPrefs = create<FollowingRadarPrefsState>((set) => ({
  windowDays: 30,
  sortBy: 'resonance',
  followedCount: 0,
  syncedAt: null,
  budgetExhausted: false,
  setWindowDays: (windowDays) => set({ windowDays }),
  setSortBy: (sortBy) => set({ sortBy }),
  setSyncMeta: ({ followedCount, syncedAt, budgetExhausted }) =>
    set({ followedCount, syncedAt, budgetExhausted }),
  resetMeta: () => set({ followedCount: 0, syncedAt: null, budgetExhausted: false }),
}));

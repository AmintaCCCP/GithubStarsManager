import { create } from 'zustand';
import type { FollowingRadarSortBy, FollowingRadarWindowDays } from '../../../types';
import type { FollowingRadarStopReason } from '../../../services/followingRadarService';

interface FollowingRadarPrefsState {
  windowDays: FollowingRadarWindowDays;
  sortBy: FollowingRadarSortBy;
  followedCount: number;
  coveredCount: number;
  syncedAt: string | null;
  budgetExhausted: boolean;
  stopReason: FollowingRadarStopReason;
  setWindowDays: (days: FollowingRadarWindowDays) => void;
  setSortBy: (sortBy: FollowingRadarSortBy) => void;
  setSyncMeta: (meta: {
    followedCount: number;
    coveredCount?: number;
    syncedAt: string | null;
    budgetExhausted: boolean;
    stopReason?: FollowingRadarStopReason;
  }) => void;
  resetMeta: () => void;
}

export const useFollowingRadarPrefs = create<FollowingRadarPrefsState>((set) => ({
  windowDays: 30,
  sortBy: 'resonance',
  followedCount: 0,
  coveredCount: 0,
  syncedAt: null,
  budgetExhausted: false,
  stopReason: null,
  setWindowDays: (windowDays) => set({ windowDays }),
  setSortBy: (sortBy) => set({ sortBy }),
  setSyncMeta: ({
    followedCount,
    coveredCount = 0,
    syncedAt,
    budgetExhausted,
    stopReason = null,
  }) => set({ followedCount, coveredCount, syncedAt, budgetExhausted, stopReason }),
  resetMeta: () =>
    set({
      followedCount: 0,
      coveredCount: 0,
      syncedAt: null,
      budgetExhausted: false,
      stopReason: null,
    }),
}));

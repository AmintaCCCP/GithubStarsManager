export const GIST_FILTERS_RESET_EVENT = 'gsm:gist-filters-reset';
export const OPEN_STAR_HYGIENE_DRAWER_EVENT = 'gsm:open-star-hygiene-drawer';

export interface OpenStarHygieneDrawerDetail {
  tab?: 'profile' | 'hygiene';
  focusRepoId?: number | null;
}

export function dispatchGistFiltersReset(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(GIST_FILTERS_RESET_EVENT));
}

export function dispatchOpenStarHygieneDrawer(detail: OpenStarHygieneDrawerDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<OpenStarHygieneDrawerDetail>(OPEN_STAR_HYGIENE_DRAWER_EVENT, { detail }),
  );
}

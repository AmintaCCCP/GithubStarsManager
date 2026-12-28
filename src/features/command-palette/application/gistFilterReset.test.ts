import { describe, expect, it, vi } from 'vitest';
import {
  dispatchGistFiltersReset,
  dispatchOpenStarHygieneDrawer,
  GIST_FILTERS_RESET_EVENT,
  OPEN_STAR_HYGIENE_DRAWER_EVENT,
  type OpenStarHygieneDrawerDetail,
} from './gistFilterReset';

describe('gistFilterReset & star hygiene drawer events', () => {
  it('dispatches GIST_FILTERS_RESET_EVENT on window', () => {
    const listener = vi.fn();
    window.addEventListener(GIST_FILTERS_RESET_EVENT, listener);

    dispatchGistFiltersReset();
    expect(listener).toHaveBeenCalledTimes(1);

    window.removeEventListener(GIST_FILTERS_RESET_EVENT, listener);
  });

  it('dispatches OPEN_STAR_HYGIENE_DRAWER_EVENT with tab and focusRepoId detail', () => {
    const received: OpenStarHygieneDrawerDetail[] = [];
    const listener = (event: Event) => {
      received.push((event as CustomEvent<OpenStarHygieneDrawerDetail>).detail);
    };
    window.addEventListener(OPEN_STAR_HYGIENE_DRAWER_EVENT, listener);

    dispatchOpenStarHygieneDrawer({ tab: 'hygiene', focusRepoId: 42 });
    expect(received).toEqual([{ tab: 'hygiene', focusRepoId: 42 }]);

    window.removeEventListener(OPEN_STAR_HYGIENE_DRAWER_EVENT, listener);
  });
});

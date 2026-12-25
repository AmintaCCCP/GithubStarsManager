import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProfileStatusBanners } from './ProfileStatusBanners';

const mocks = vi.hoisted(() => ({
  isSwitching: true,
  otherTabSwitched: false,
  backendProfilesUnsupported: false,
  activeProfileId: 'default',
  profiles: [{ id: 'default', name: 'Default', login: 'default' }],
  switchAccount: vi.fn(),
  reloadPage: vi.fn(),
}));

vi.mock('../hooks/useAccountProfiles', () => ({
  useAccountProfiles: () => mocks,
}));

vi.mock('../store/useAppStore', () => ({
  useAppStore: (selector?: (s: Record<string, unknown>) => unknown) => {
    const state = {
      isAuthenticated: true,
      language: 'en',
    };
    return selector ? selector(state) : state;
  },
}));

describe('ProfileStatusBanners', () => {
  beforeEach(() => {
    mocks.isSwitching = true;
    mocks.otherTabSwitched = false;
    mocks.backendProfilesUnsupported = false;
  });

  it('uses the semantic z-lightbox token on the fullscreen account-switching overlay', () => {
    render(<ProfileStatusBanners />);

    const overlay = screen.getByRole('status');
    expect(overlay.className).toContain('z-lightbox');
    expect(overlay.className).not.toContain('z-50');
  });
});

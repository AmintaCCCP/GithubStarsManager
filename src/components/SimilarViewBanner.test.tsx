import { render, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  state: { language: 'ar' as string },
}));

vi.mock('../store/useAppStore', () => ({
  useAppStore: (selector: (state: typeof mocks.state) => unknown) => selector(mocks.state),
}));

import { ensureLanguageLoaded } from '../i18n';
import { SimilarViewBanner } from './SimilarViewBanner';

describe('SimilarViewBanner', () => {
  beforeAll(async () => {
    await Promise.all([ensureLanguageLoaded('ar'), ensureLanguageLoaded('en')]);
  });

  it('renders the Arabic sentence without leaking the empty suffix key', () => {
    mocks.state.language = 'ar';
    const { container } = render(
      <SimilarViewBanner anchorRepoName="vitejs/vite" onReset={() => {}} language="ar" />,
    );
    expect(container.textContent).not.toContain('similarViewBanner.text');
    expect(container.textContent).toContain('عرض مستودعات مشابهة لـ vitejs/vite');
    expect(screen.getByRole('button', { name: 'إعادة التعيين' })).toBeTruthy();
  });

  it('renders the English sentence without leaking the empty suffix key', () => {
    mocks.state.language = 'en';
    const { container } = render(
      <SimilarViewBanner anchorRepoName="vitejs/vite" onReset={() => {}} language="en" />,
    );
    expect(container.textContent).not.toContain('similarViewBanner.text');
    expect(container.textContent).toContain('Viewing similar repositories of vitejs/vite');
  });
});

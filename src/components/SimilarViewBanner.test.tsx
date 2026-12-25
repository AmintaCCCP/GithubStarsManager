import { fireEvent, render, screen } from '@testing-library/react';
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
    await Promise.all([
      ensureLanguageLoaded('ar'),
      ensureLanguageLoaded('en'),
      ensureLanguageLoaded('zh'),
    ]);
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

  it('renders loading status copy and cancel button when status is loading', () => {
    mocks.state.language = 'zh';
    const onCancel = vi.fn();
    const onReset = vi.fn();
    render(
      <SimilarViewBanner
        anchorRepoName="vite"
        status="loading"
        onReset={onReset}
        onCancel={onCancel}
        language="zh"
      />,
    );

    const statusRegion = screen.getByRole('status');
    expect(statusRegion.textContent).toContain('正在查找 vite 的相似仓库…');
    fireEvent.click(screen.getByRole('button', { name: '取消查找' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onReset).not.toHaveBeenCalled();
  });

  it('renders error status copy and reset button when status is error', () => {
    mocks.state.language = 'zh';
    const onReset = vi.fn();
    const { container } = render(
      <SimilarViewBanner anchorRepoName="vite" status="error" onReset={onReset} language="zh" />,
    );

    expect(container.textContent).toContain('查找 vite 的相似仓库失败');
    fireEvent.click(screen.getByRole('button', { name: '重置' }));
    expect(onReset).toHaveBeenCalledTimes(1);
  });
});

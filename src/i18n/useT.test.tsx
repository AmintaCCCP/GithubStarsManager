import { useMemo } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __resetLocaleLoaderForTests,
  ensureLanguageTierLoaded,
  hasLanguageTierLoaded,
  i18n,
  type I18nNamespace,
} from './index';
import { useT, type TranslateFn } from './useT';
import { desktopBridge } from '../services/electronProxy';
import type { AppLanguage } from './languages';

const mockState = vi.hoisted(() => ({
  language: 'zh' as AppLanguage,
}));

vi.mock('../store/useAppStore', () => ({
  useAppStore: Object.assign(
    vi.fn((selector?: (state: typeof mockState) => unknown) =>
      selector ? selector(mockState) : mockState,
    ),
    {
      getState: () => mockState,
    },
  ),
}));

function makeJsonResponse(body: Record<string, Record<string, unknown>>): Response {
  return {
    ok: true,
    status: 200,
    json: async () => body,
  } as Response;
}

const DeferredProbe: React.FC<{ namespace: I18nNamespace; i18nKey: string }> = ({
  namespace,
  i18nKey,
}) => {
  const t = useT(namespace);
  return <div data-testid="probe">{t(i18nKey)}</div>;
};

describe('useT on-demand deferred locale loading', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockState.language = 'zh';
    __resetLocaleLoaderForTests({ clearResources: true });
    vi.spyOn(desktopBridge, 'isSupported').mockReturnValue(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads the active language deferred tier on demand when a deferred namespace is used and re-renders', async () => {
    let resolveZhDeferred!: (value: Response) => void;
    const zhDeferredPromise = new Promise<Response>((resolve) => {
      resolveZhDeferred = resolve;
    });

    const fetchMock = vi.fn((url: string) => {
      if (url === './locales/en/deferred.json') {
        return Promise.resolve(
          makeJsonResponse({
            gists: {},
            releases: {},
            discovery: {},
            chat: { title: 'Chat History' },
            plugins: {},
            settings: {},
            search: {},
            ai: {},
            services: {},
          }),
        );
      }
      if (url === './locales/zh/deferred.json') {
        return zhDeferredPromise;
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });
    vi.stubGlobal('fetch', fetchMock);

    // Preload English fallback deferred bundle to simulate the fallback-to-English bug condition
    await ensureLanguageTierLoaded('en', 'deferred');
    expect(hasLanguageTierLoaded('zh', 'deferred')).toBe(false);

    render(<DeferredProbe namespace="chat" i18nKey="title" />);

    expect(screen.getByTestId('probe')).toHaveTextContent('Chat History');
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith('./locales/zh/deferred.json');
    });

    resolveZhDeferred(
      makeJsonResponse({
        gists: {},
        releases: { heading: '版本动态' },
        discovery: {},
        chat: { title: '问答历史' },
        plugins: {},
        settings: {},
        search: {},
        ai: {},
        services: {},
      }),
    );

    await waitFor(() => {
      expect(screen.getByTestId('probe')).toHaveTextContent('问答历史');
    });
    expect(hasLanguageTierLoaded('zh', 'deferred')).toBe(true);
  });

  it('does not fetch deferred tier when using a core namespace', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    render(<DeferredProbe namespace="repositories" i18nKey="repositoryList.ai-analysis" />);

    await Promise.resolve();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refreshes useMemo(() => t(...), [t]) when the matching namespace resource bundle loads asynchronously', async () => {
    i18n.addResourceBundle('en', 'repositories', {
      'repositoryCard.no-description': 'No description available',
    });

    const MemoizedProbe: React.FC = () => {
      const t = useT('repositories');
      const memoizedLabel = useMemo(() => t('repositoryCard.no-description'), [t]);
      return <div data-testid="memo-probe">{memoizedLabel}</div>;
    };

    render(<MemoizedProbe />);
    expect(screen.getByTestId('memo-probe')).toHaveTextContent('No description available');

    act(() => {
      i18n.addResourceBundle('zh', 'repositories', {
        'repositoryCard.no-description': '暂无描述',
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('memo-probe')).toHaveTextContent('暂无描述');
    });
  });

  it('keeps t function reference stable when a resource for an unrelated language loads', () => {
    const capturedRefs: TranslateFn[] = [];

    const RefTracker: React.FC = () => {
      const t = useT('repositories');
      capturedRefs.push(t);
      return <div data-testid="ref-tracker">{t('repositoryCard.no-description')}</div>;
    };

    render(<RefTracker />);
    expect(capturedRefs).toHaveLength(1);
    const initialRef = capturedRefs[0];

    act(() => {
      i18n.addResourceBundle('ja', 'repositories', {
        'repositoryCard.no-description': '説明なし',
      });
      i18n.addResourceBundle('ja', 'gists', { title: 'コード片' });
    });

    expect(capturedRefs).toHaveLength(1);
    expect(capturedRefs[0]).toBe(initialRef);

    act(() => {
      i18n.addResourceBundle('zh', 'repositories', {
        'repositoryCard.no-description': '暂无描述',
      });
    });

    expect(capturedRefs.length).toBeGreaterThan(1);
    expect(capturedRefs[capturedRefs.length - 1]).not.toBe(initialRef);
  });

  // Regression: 56 call sites translate keys of ANOTHER namespace (`t('other:key')`),
  // and the deferred tier (search/plugins/chat/…) loads in a separate async step
  // after core (idle prefetch in main.tsx, App view effect). A component bound to a
  // core namespace must still refresh when such a bundle arrives, otherwise it keeps
  // showing raw keys until an unrelated re-render happens.
  const CrossNamespaceProbe: React.FC = () => {
    const t = useT('app');
    const memoizedMode = useMemo(() => t('search:explanation.mode-vector'), [t]);
    return (
      <div>
        <div data-testid="inline">{t('search:explanation.mode-ai')}</div>
        <div data-testid="memoized">{memoizedMode}</div>
      </div>
    );
  };

  it('refreshes cross-namespace keys when another namespace bundle loads for the active language', async () => {
    i18n.addResourceBundle('zh', 'app', { 'header.title': '仓库' });
    i18n.addResourceBundle('en', 'app', { 'header.title': 'Repositories' });

    render(<CrossNamespaceProbe />);
    // i18next returns the bare key while the `search` namespace has no bundle at all.
    expect(screen.getByTestId('inline')).toHaveTextContent('explanation.mode-ai');
    expect(screen.getByTestId('memoized')).toHaveTextContent('explanation.mode-vector');

    await act(async () => {
      i18n.addResourceBundle('zh', 'search', {
        'explanation.mode-ai': 'AI 模式',
        'explanation.mode-vector': '向量模式',
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('inline')).toHaveTextContent('AI 模式');
      expect(screen.getByTestId('memoized')).toHaveTextContent('向量模式');
    });
  });

  it('refreshes cross-namespace keys when the fallback language bundle for another namespace loads', async () => {
    i18n.addResourceBundle('zh', 'app', { 'header.title': '仓库' });

    render(<CrossNamespaceProbe />);
    expect(screen.getByTestId('inline')).toHaveTextContent('explanation.mode-ai');
    expect(screen.getByTestId('memoized')).toHaveTextContent('explanation.mode-vector');

    await act(async () => {
      i18n.addResourceBundle('en', 'search', {
        'explanation.mode-ai': 'AI mode',
        'explanation.mode-vector': 'Vector mode',
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('inline')).toHaveTextContent('AI mode');
      expect(screen.getByTestId('memoized')).toHaveTextContent('Vector mode');
    });
  });
});

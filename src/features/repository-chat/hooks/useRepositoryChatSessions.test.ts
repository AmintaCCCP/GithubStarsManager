import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRepositoryChatSessions } from './useRepositoryChatSessions';
import { repositoryChatStorage } from '../../../services/repositoryChatStorage';
import type { Repository } from '../../../types';
import type { RepositoryChatMessage } from '../../../types/repositoryChat';

const mocks = vi.hoisted(() => ({
  appState: {} as Record<string, unknown>,
}));

vi.mock('../../../store/useAppStore', () => {
  return {
    useAppStore: Object.assign(
      (selector: (value: Record<string, unknown>) => unknown) => selector(mocks.appState),
      { getState: () => mocks.appState },
    ),
  };
});

const repository = {
  id: 1,
  full_name: 'owner/repo-one',
  description: 'demo description',
  html_url: 'https://github.com/owner/repo-one',
  language: 'TypeScript',
  owner: { login: 'owner', avatar_url: 'https://example.com/avatar.png' },
} as unknown as Repository;

describe('useRepositoryChatSessions global history notification', () => {
  beforeEach(() => {
    mocks.appState = {
      language: 'zh',
      githubToken: 'test-token',
      user: { id: 42, login: 'test-user' },
      repositoryChatSettings: { retainSessionDays: 90 },
    };
    window.localStorage.clear();
    Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    mocks.appState = {};
  });

  it('创建会话后派发全局历史刷新事件', async () => {
    const dispatchSpy = vi.fn();
    window.addEventListener('gsm:global-chat-history-changed', dispatchSpy);
    try {
      const { result } = renderHook(() =>
        useRepositoryChatSessions({
          repository,
          language: 'zh',
          resolveSourceRefSha: async () => 'abc123def456',
        }),
      );

      let sessionId = '';
      await act(async () => {
        sessionId = (await result.current.createSession())?.id ?? '';
      });

      expect(sessionId).toBeTruthy();
      const saved = await repositoryChatStorage.getSession(sessionId, {
        accountId: '42',
        accountLogin: 'test-user',
      });
      expect(saved?.accountId).toBe('42');
      expect(saved?.repoSnapshot).toEqual({
        ownerLogin: 'owner',
        ownerAvatarUrl: 'https://example.com/avatar.png',
        htmlUrl: 'https://github.com/owner/repo-one',
        description: 'demo description',
        language: 'TypeScript',
      });
      expect(dispatchSpy).toHaveBeenCalled();
    } finally {
      window.removeEventListener('gsm:global-chat-history-changed', dispatchSpy);
    }
  });

  it('删除会话后派发全局历史刷新事件', async () => {
    const dispatchSpy = vi.fn();
    window.addEventListener('gsm:global-chat-history-changed', dispatchSpy);
    try {
      const { result } = renderHook(() =>
        useRepositoryChatSessions({
          repository,
          language: 'zh',
          resolveSourceRefSha: async () => 'abc123def456',
        }),
      );

      let sessionId = '';
      await act(async () => {
        sessionId = (await result.current.createSession())?.id ?? '';
      });
      dispatchSpy.mockClear();

      await act(async () => {
        await result.current.deleteSession(sessionId);
      });
      expect(dispatchSpy).toHaveBeenCalled();
    } finally {
      window.removeEventListener('gsm:global-chat-history-changed', dispatchSpy);
    }
  });

  it('切换会话时先清空旧消息并保持加载态，避免在错误会话下显示旧回答', async () => {
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;
    const at = (offsetMs: number) => new Date(now + offsetMs).toISOString();
    const base = {
      repoId: repository.id,
      accountId: '42',
      accountLogin: 'test-user',
      repoFullName: repository.full_name,
      sourceRefSha: 'abc123def456',
      title: 'Session',
      createdAt: at(-3 * day),
      updatedAt: at(-3 * day),
    };
    await repositoryChatStorage.saveSession({ ...base, id: 'older', updatedAt: at(-2 * day) });
    await repositoryChatStorage.saveSession({ ...base, id: 'newer', updatedAt: at(-day) });
    await repositoryChatStorage.saveMessage({
      id: 'older-message',
      sessionId: 'older',
      role: 'assistant',
      content: 'Older answer',
      status: 'complete',
      evidenceIds: [],
      createdAt: at(-2 * day + 1000),
    });
    await repositoryChatStorage.saveMessage({
      id: 'newer-message',
      sessionId: 'newer',
      role: 'assistant',
      content: 'Newest answer',
      status: 'complete',
      evidenceIds: [],
      createdAt: at(-day + 1000),
    });

    const { result } = renderHook(() =>
      useRepositoryChatSessions({
        repository,
        language: 'zh',
        resolveSourceRefSha: async () => 'abc123def456',
      }),
    );
    await waitFor(() => expect(result.current.sessions).toHaveLength(2));
    await waitFor(() => expect(result.current.messages).toHaveLength(1));

    const olderMessage: RepositoryChatMessage = {
      id: 'older-message',
      sessionId: 'older',
      role: 'assistant',
      content: 'Older answer after switch',
      status: 'complete',
      evidenceIds: [],
      createdAt: at(-2 * day + 2000),
    };
    let resolveMessages!: (messages: RepositoryChatMessage[]) => void;
    vi.spyOn(repositoryChatStorage, 'listMessages').mockReturnValueOnce(
      new Promise((resolve) => {
        resolveMessages = resolve;
      }),
    );
    let selecting!: Promise<boolean>;
    await act(async () => {
      selecting = result.current.selectSession('older');
      await Promise.resolve();
    });

    expect(result.current.activeSession?.id).toBe('older');
    expect(result.current.messages).toEqual([]);
    expect(result.current.isLoading).toBe(true);

    await act(async () => {
      resolveMessages([olderMessage]);
      await selecting;
    });
    expect(result.current.isLoading).toBe(false);
    expect(result.current.messages).toEqual([olderMessage]);
  });

  it('retries an initial message load once after storage recovers', async () => {
    const at = new Date().toISOString();
    await repositoryChatStorage.saveSession({
      id: 'retry-session',
      repoId: repository.id,
      accountId: '42',
      accountLogin: 'test-user',
      repoFullName: repository.full_name,
      sourceRefSha: 'abc123def456',
      title: 'Retry session',
      createdAt: at,
      updatedAt: at,
    });
    const message: RepositoryChatMessage = {
      id: 'retry-message',
      sessionId: 'retry-session',
      role: 'assistant',
      content: 'Recovered answer',
      status: 'complete',
      evidenceIds: [],
      createdAt: at,
    };
    const { result } = renderHook(() =>
      useRepositoryChatSessions({
        repository,
        language: 'zh',
        resolveSourceRefSha: async () => 'abc123def456',
      }),
    );
    await waitFor(() => expect(result.current.sessions).toHaveLength(1));
    vi.spyOn(repositoryChatStorage, 'listMessages')
      .mockRejectedValueOnce(new Error('storage temporarily unavailable'))
      .mockResolvedValueOnce([message]);

    let selected = false;
    await act(async () => {
      selected = await result.current.selectSession('retry-session');
    });

    expect(selected).toBe(true);
    expect(result.current.error).toBeNull();
    expect(result.current.messages).toEqual([message]);
  });

  it('登录态消失时结束加载，不把上一账号的刷新状态锁死', async () => {
    vi.spyOn(repositoryChatStorage, 'purgeExpiredSessions').mockReturnValueOnce(
      new Promise(() => undefined),
    );
    const { result, rerender } = renderHook(() =>
      useRepositoryChatSessions({
        repository,
        language: 'zh',
        resolveSourceRefSha: async () => 'abc123def456',
      }),
    );
    await waitFor(() => expect(result.current.isLoading).toBe(true));

    mocks.appState = { ...mocks.appState, user: null };
    rerender();

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.sessions).toEqual([]);
    expect(result.current.messages).toEqual([]);
  });

  it('refresh 进行中调用 startDraft 时立即解除加载态，不会因 operationId 错位导致 isLoading 永久卡死', async () => {
    let resolveList!: (
      sessions: Awaited<ReturnType<typeof repositoryChatStorage.listSessionsByRepository>>,
    ) => void;
    vi.spyOn(repositoryChatStorage, 'listSessionsByRepository').mockReturnValueOnce(
      new Promise((resolve) => {
        resolveList = resolve;
      }),
    );

    const { result } = renderHook(() =>
      useRepositoryChatSessions({
        repository: { ...repository, id: 0 },
        scope: 'global',
        language: 'zh',
      }),
    );

    expect(result.current.isLoading).toBe(true);

    act(() => {
      result.current.startDraft();
    });

    expect(result.current.isLoading).toBe(false);
    expect(result.current.activeSession).toBeNull();
    expect(result.current.messages).toEqual([]);

    await act(async () => {
      resolveList([]);
      await Promise.resolve();
    });

    expect(result.current.isLoading).toBe(false);
  });

  it('initialDraft 为 true 时加载历史全库会话列表但保持空白草稿态并正常结束加载', async () => {
    const at = new Date().toISOString();
    await repositoryChatStorage.saveSession({
      id: 'existing-global',
      repoId: 0,
      scope: 'global',
      accountId: '42',
      accountLogin: 'test-user',
      repoFullName: '__global_starred_library__',
      sourceRefSha: 'global',
      title: '历史全库会话',
      createdAt: at,
      updatedAt: at,
    });
    await repositoryChatStorage.saveMessage({
      id: 'existing-global-msg',
      sessionId: 'existing-global',
      role: 'assistant',
      content: '旧回答',
      status: 'complete',
      evidenceIds: [],
      createdAt: at,
    });

    const { result } = renderHook(() =>
      useRepositoryChatSessions({
        repository: { ...repository, id: 0 },
        scope: 'global',
        language: 'zh',
        initialDraft: true,
      }),
    );

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.sessions).toHaveLength(1);
    expect(result.current.sessions[0]?.id).toBe('existing-global');
    expect(result.current.activeSession).toBeNull();
    expect(result.current.messages).toEqual([]);
  });

  it('initialDraft 为 true 创建新会话后，切换语言或手动 refresh 仍保留新会话而非清空回草稿态', async () => {
    const at = new Date(Date.now() - 60_000).toISOString();
    await repositoryChatStorage.saveSession({
      id: 'older-global',
      repoId: 0,
      scope: 'global',
      accountId: '42',
      accountLogin: 'test-user',
      repoFullName: '__global_starred_library__',
      sourceRefSha: 'global',
      title: '较早的全库会话',
      createdAt: at,
      updatedAt: at,
    });

    const listSpy = vi.spyOn(repositoryChatStorage, 'listSessionsByRepository');
    const globalRepo = { ...repository, id: 0 };
    const { result, rerender } = renderHook(
      ({ language }: { language: 'zh' | 'en' }) =>
        useRepositoryChatSessions({
          repository: globalRepo,
          scope: 'global',
          language,
          initialDraft: true,
        }),
      { initialProps: { language: 'zh' as 'zh' | 'en' } },
    );

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.activeSession).toBeNull();

    let createdId = '';
    await act(async () => {
      createdId = (await result.current.createSession())?.id ?? '';
    });
    expect(createdId).toBeTruthy();
    expect(result.current.activeSession?.id).toBe(createdId);

    // 模拟用户切到设置页修改 language 后返回，触发 refresh
    const callsBeforeLanguageChange = listSpy.mock.calls.length;
    rerender({ language: 'en' });
    await waitFor(() =>
      expect(listSpy.mock.calls.length).toBeGreaterThan(callsBeforeLanguageChange),
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.activeSession?.id).toBe(createdId);

    // 再次手动 refresh 也不应被重置回空白草稿态
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.activeSession?.id).toBe(createdId);
  });

  it('切换 initialDraft prop 不会触发多余的 listSessionsByRepository 调用', async () => {
    const listSpy = vi.spyOn(repositoryChatStorage, 'listSessionsByRepository');
    const globalRepo = { ...repository, id: 0 };

    const { result, rerender } = renderHook(
      ({ initialDraft }: { initialDraft: boolean }) =>
        useRepositoryChatSessions({
          repository: globalRepo,
          scope: 'global',
          language: 'zh',
          initialDraft,
        }),
      { initialProps: { initialDraft: true } },
    );

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    const callsAfterMount = listSpy.mock.calls.length;
    expect(callsAfterMount).toBeGreaterThan(0);

    rerender({ initialDraft: false });
    rerender({ initialDraft: true });
    await act(async () => {
      await Promise.resolve();
    });

    expect(listSpy).toHaveBeenCalledTimes(callsAfterMount);
  });
});

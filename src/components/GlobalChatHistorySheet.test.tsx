import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GlobalChatHistorySheet } from './GlobalChatHistorySheet';
import { DialogProvider } from '../hooks/useDialog';
import { repositoryChatStorage } from '../services/repositoryChatStorage';
import type { Repository } from '../types';
import type { RepositoryChatSession } from '../types/repositoryChat';

vi.mock('../store/useAppStore', () => ({
  useAppStore: (
    selector: (state: {
      language: 'zh';
      repositories: Repository[];
      user: { id: number; login: string } | null;
    }) => unknown,
  ) => selector({ language: 'zh', repositories: storeRepositories, user: storeUser }),
}));

const createRepository = (id: number, fullName: string): Repository =>
  ({
    id,
    name: fullName.split('/')[1],
    full_name: fullName,
    owner: { login: fullName.split('/')[0], avatar_url: 'https://example.com/avatar.png' },
  }) as unknown as Repository;

const createSession = (
  id: string,
  repoId: number,
  repoFullName: string,
  updatedAt: string,
  accountLogin = 'current-user',
  accountId = '1',
): RepositoryChatSession => ({
  id,
  repoId,
  accountId,
  repoFullName,
  sourceRefSha: 'abcdef1234567890',
  title: `title-${id}`,
  createdAt: updatedAt,
  updatedAt,
  ...(accountLogin ? { accountLogin } : {}),
});

const saveSession = async (session: RepositoryChatSession, withMessage = true): Promise<void> => {
  await repositoryChatStorage.saveSession(session);
  if (withMessage) {
    await repositoryChatStorage.saveMessage({
      id: `message-${session.id}`,
      sessionId: session.id,
      role: 'user',
      content: 'Question',
      status: 'complete',
      evidenceIds: [],
      createdAt: session.createdAt,
    });
  }
};

const repositories = [createRepository(1, 'owner/repo-one'), createRepository(2, 'owner/repo-two')];

// 模拟“搜索结果为子集”的场景：全局历史不再依赖传入的仓库列表。
let storeRepositories: Repository[] = repositories;
let storeUser: { id: number; login: string } | null = { id: 1, login: 'current-user' };

const renderSheet = (ui: React.ReactElement) => render(<DialogProvider>{ui}</DialogProvider>);

describe('GlobalChatHistorySheet', () => {
  beforeEach(() => {
    window.localStorage.clear();
    Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined });
    storeRepositories = repositories;
    storeUser = { id: 1, login: 'current-user' };
  });

  it('按更新时间倒序列出跨仓会话', async () => {
    await saveSession(createSession('older', 1, 'owner/repo-one', '2026-08-24T00:00:00.000Z'));
    await saveSession(createSession('newer', 2, 'owner/repo-two', '2026-08-26T00:00:00.000Z'));

    renderSheet(<GlobalChatHistorySheet isOpen onClose={() => {}} onSelectSession={() => {}} />);

    const items = await screen.findAllByTitle(/进入 owner\//);
    expect(screen.getByRole('heading', { name: /问答历史\s*\(2\)/ })).toBeInTheDocument();
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringContaining('title-newer'),
      expect.stringContaining('title-older'),
    ]);
  });

  it('按标题或仓库名过滤并进入对应仓库会话', async () => {
    await saveSession(createSession('s1', 1, 'owner/repo-one', '2026-08-24T00:00:00.000Z'));
    await saveSession(createSession('s2', 2, 'owner/repo-two', '2026-08-26T00:00:00.000Z'));
    const onSelectSession = vi.fn();

    renderSheet(
      <GlobalChatHistorySheet isOpen onClose={() => {}} onSelectSession={onSelectSession} />,
    );
    await screen.findByTitle('进入 owner/repo-one 的会话');

    const searchInput = screen.getByLabelText('搜索问答历史');
    expect(screen.queryByRole('button', { name: '清除搜索' })).toBeNull();

    fireEvent.change(searchInput, { target: { value: 'repo-two' } });
    expect(screen.getByRole('heading', { name: /问答历史\s*\(1\/2\)/ })).toBeInTheDocument();
    expect(screen.queryByTitle('进入 owner/repo-one 的会话')).toBeNull();

    fireEvent.click(screen.getByTitle('进入 owner/repo-two 的会话'));
    expect(onSelectSession).toHaveBeenCalledWith(repositories[1], 's2');
  });

  it('清空搜索按钮可重置输入、恢复完整列表并重新聚焦输入框，纯空格不触发筛选计数', async () => {
    await saveSession(createSession('s1', 1, 'owner/repo-one', '2026-08-24T00:00:00.000Z'));
    await saveSession(createSession('s2', 2, 'owner/repo-two', '2026-08-26T00:00:00.000Z'));

    renderSheet(<GlobalChatHistorySheet isOpen onClose={() => {}} onSelectSession={() => {}} />);
    await screen.findByTitle('进入 owner/repo-one 的会话');

    const searchInput = screen.getByLabelText('搜索问答历史') as HTMLInputElement;

    // 仅输入空格：不进入筛选计数格式，但显示清空按钮以便一键清除。
    fireEvent.change(searchInput, { target: { value: '   ' } });
    expect(screen.getByRole('heading', { name: /问答历史\s*\(2\)/ })).toBeInTheDocument();
    const clearButton = screen.getByRole('button', { name: '清除搜索' });
    fireEvent.click(clearButton);
    expect(searchInput.value).toBe('');
    expect(document.activeElement).toBe(searchInput);
    expect(screen.queryByRole('button', { name: '清除搜索' })).toBeNull();

    // 输入关键词后显示筛选计数与清空按钮，点击后恢复完整列表并保持聚焦。
    fireEvent.change(searchInput, { target: { value: 'repo-two' } });
    expect(screen.getByRole('heading', { name: /问答历史\s*\(1\/2\)/ })).toBeInTheDocument();
    expect(screen.queryByTitle('进入 owner/repo-one 的会话')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
    expect(searchInput.value).toBe('');
    expect(document.activeElement).toBe(searchInput);
    expect(screen.getByRole('heading', { name: /问答历史\s*\(2\)/ })).toBeInTheDocument();
    expect(screen.getByTitle('进入 owner/repo-one 的会话')).toBeInTheDocument();
    expect(screen.getByTitle('进入 owner/repo-two 的会话')).toBeInTheDocument();
  });

  it('超过 50 条会话分页截断时在标题栏展示 (50+) 与筛选态 (N/50+)，加载下一页后同步更新计数', async () => {
    const observers: Array<{ cb: IntersectionObserverCallback }> = [];
    class MockIntersectionObserver {
      cb: IntersectionObserverCallback;
      constructor(cb: IntersectionObserverCallback) {
        this.cb = cb;
        observers.push(this);
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    Object.defineProperty(window, 'IntersectionObserver', {
      configurable: true,
      value: MockIntersectionObserver,
    });

    try {
      for (let i = 0; i < 55; i += 1) {
        await saveSession(
          createSession(
            `p${i}`,
            1,
            i < 3 ? 'owner/rust-tool' : 'owner/repo-one',
            `2026-08-24T00:00:${String(i % 60).padStart(2, '0')}.${String(i).padStart(3, '0')}Z`,
          ),
        );
      }

      renderSheet(<GlobalChatHistorySheet isOpen onClose={() => {}} onSelectSession={() => {}} />);
      await screen.findAllByTitle(/进入 owner\//);

      expect(screen.getByRole('heading', { name: /问答历史\s*\(50\+\)/ })).toBeInTheDocument();

      fireEvent.change(screen.getByLabelText('搜索问答历史'), { target: { value: 'p54' } });
      expect(screen.getByRole('heading', { name: /问答历史\s*\(1\/50\+\)/ })).toBeInTheDocument();

      // 触发加载下一页：全部 55 条加载完成后，hasMore 变为 false，计数同步更新为 (1/55)
      await waitFor(() => expect(observers.length).toBeGreaterThan(0));
      const observer = observers[observers.length - 1];
      await act(async () => {
        observer.cb(
          [{ isIntersecting: true } as IntersectionObserverEntry],
          {} as IntersectionObserver,
        );
      });
      expect(
        await screen.findByRole('heading', { name: /问答历史\s*\(1\/55\)/ }),
      ).toBeInTheDocument();

      // 清空搜索后恢复为 (55)
      fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
      expect(screen.getByRole('heading', { name: /问答历史\s*\(55\)/ })).toBeInTheDocument();
    } finally {
      Object.defineProperty(window, 'IntersectionObserver', {
        configurable: true,
        value: undefined,
      });
    }
  });

  it('删除会话后立即从列表移除并可通过撤销 Toast 恢复（即使抽屉已关闭）', async () => {
    await saveSession(createSession('doomed', 1, 'owner/repo-one', '2026-08-26T00:00:00.000Z'));

    const { rerender } = renderSheet(
      <GlobalChatHistorySheet isOpen onClose={() => {}} onSelectSession={() => {}} />,
    );
    await screen.findByTitle('进入 owner/repo-one 的会话');

    const item = screen.getByTitle('进入 owner/repo-one 的会话').closest('li') as HTMLElement;
    fireEvent.click(within(item).getByRole('button', { name: /删除会话/ }));

    expect(await screen.findByText('还没有保存的问答会话。')).toBeTruthy();
    const undoButton = await screen.findByRole('button', { name: '撤销' });

    // Close the sheet before clicking Undo; the floating toast must still restore the exact record.
    rerender(
      <DialogProvider>
        <GlobalChatHistorySheet isOpen={false} onClose={() => {}} onSelectSession={() => {}} />
      </DialogProvider>,
    );
    fireEvent.click(undoButton);

    await waitFor(async () => {
      const restored = await repositoryChatStorage.listRecentSessions(
        { accountId: '1', accountLogin: 'current-user' },
        10,
      );
      expect(restored.some((s) => s.id === 'doomed')).toBe(true);
    });
  });

  it('仅在撤销 Toast 关闭且未撤销时才永久删除会话，悬停超过 6500ms 仍可撤销', async () => {
    await saveSession(createSession('hover-safe', 1, 'owner/repo-one', '2026-08-26T00:00:00.000Z'));
    const permDeleteSpy = vi.spyOn(repositoryChatStorage, 'permanentlyDeleteSession');

    renderSheet(<GlobalChatHistorySheet isOpen onClose={() => {}} onSelectSession={() => {}} />);
    await screen.findByTitle('进入 owner/repo-one 的会话');
    permDeleteSpy.mockClear();

    vi.useFakeTimers();
    try {
      const item = screen.getByTitle('进入 owner/repo-one 的会话').closest('li') as HTMLElement;
      await act(async () => {
        fireEvent.click(within(item).getByRole('button', { name: /删除会话/ }));
        await Promise.resolve();
        await Promise.resolve();
      });

      const undoButton = screen.getByRole('button', { name: '撤销' });
      const toastEl = undoButton.closest('li') as HTMLElement;

      // Hovering pauses Radix Toast beyond the old 6500ms wall-clock timeout
      act(() => {
        fireEvent.pointerMove(toastEl);
        vi.advanceTimersByTime(10000);
      });
      expect(permDeleteSpy).not.toHaveBeenCalled();

      // Dismissing without Undo triggers permanent deletion
      const region = document.querySelector('[role="region"]') as HTMLElement;
      await act(async () => {
        fireEvent.pointerLeave(region);
        vi.advanceTimersByTime(6500);
        await Promise.resolve();
      });
      expect(permDeleteSpy).toHaveBeenCalledWith(
        'hover-safe',
        { accountId: '1', accountLogin: 'current-user' },
        { onlyIfDeleted: true },
      );
    } finally {
      vi.useRealTimers();
      permDeleteSpy.mockRestore();
    }
  });

  it('撤销恢复失败时被安全捕获，不产生未处理的 Promise 拒绝', async () => {
    await saveSession(
      createSession('fail-restore', 1, 'owner/repo-one', '2026-08-26T00:00:00.000Z'),
    );
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const restoreSpy = vi
      .spyOn(repositoryChatStorage, 'restoreSession')
      .mockRejectedValueOnce(new Error('storage error'));

    try {
      renderSheet(<GlobalChatHistorySheet isOpen onClose={() => {}} onSelectSession={() => {}} />);
      await screen.findByTitle('进入 owner/repo-one 的会话');

      const item = screen.getByTitle('进入 owner/repo-one 的会话').closest('li') as HTMLElement;
      fireEvent.click(within(item).getByRole('button', { name: /删除会话/ }));

      const undoButton = await screen.findByRole('button', { name: '撤销' });
      fireEvent.click(undoButton);

      await waitFor(() => {
        expect(warnSpy).toHaveBeenCalledWith(
          '[repository-chat] failed to restore deleted session',
          expect.any(Error),
        );
      });
    } finally {
      restoreSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it('读取失败时显示错误与重试，恢复后可重载', async () => {
    const purgeDeletedSpy = vi
      .spyOn(repositoryChatStorage, 'purgeDeletedSessions')
      .mockResolvedValue();
    const purgeEmptySpy = vi.spyOn(repositoryChatStorage, 'purgeEmptySessions').mockResolvedValue();
    const listSpy = vi.spyOn(repositoryChatStorage, 'listRecentSessions');
    listSpy.mockRejectedValueOnce(new Error('IndexedDB unavailable'));

    renderSheet(<GlobalChatHistorySheet isOpen onClose={() => {}} onSelectSession={() => {}} />);
    expect(await screen.findByText('历史加载失败，请重试。')).toBeTruthy();

    listSpy.mockResolvedValue([
      createSession('recovered', 1, 'owner/repo-one', new Date().toISOString()),
    ]);
    const retryButtons = await screen.findAllByRole('button', { name: '重试' });
    fireEvent.click(retryButtons[0]);

    expect(await screen.findByTitle('进入 owner/repo-one 的会话')).toBeTruthy();
    purgeDeletedSpy.mockRestore();
    purgeEmptySpy.mockRestore();
    listSpy.mockRestore();
  });

  it('清理失败时仍继续加载历史列表', async () => {
    const cleanupSpy = vi
      .spyOn(repositoryChatStorage, 'purgeDeletedSessions')
      .mockRejectedValueOnce(new Error('cleanup failed'));
    await saveSession(
      createSession('survives-cleanup', 1, 'owner/repo-one', new Date().toISOString()),
    );

    renderSheet(<GlobalChatHistorySheet isOpen onClose={() => {}} onSelectSession={() => {}} />);

    expect(await screen.findByTitle('进入 owner/repo-one 的会话')).toBeInTheDocument();
    cleanupSpy.mockRestore();
  });

  it('搜索处于激活状态（searchResults 为子集）时，所有会话都可点击', async () => {
    storeRepositories = [repositories[0]];
    const onSelectSession = vi.fn();
    await saveSession(createSession('s1', 1, 'owner/repo-one', '2026-08-26T00:00:00.000Z'));
    await saveSession(createSession('s2', 2, 'owner/repo-two', '2026-08-24T00:00:00.000Z'));

    renderSheet(
      <GlobalChatHistorySheet isOpen onClose={() => {}} onSelectSession={onSelectSession} />,
    );

    fireEvent.click(await screen.findByTitle('进入 owner/repo-one 的会话'));
    fireEvent.click(screen.getByTitle('进入 owner/repo-two 的会话'));

    expect(onSelectSession).toHaveBeenCalledTimes(2);
    expect(onSelectSession).toHaveBeenNthCalledWith(1, repositories[0], 's1');
    expect(onSelectSession).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ id: 2, full_name: 'owner/repo-two' }),
      's2',
    );
  });

  it('仓库已取消 Star 时显示灰色标签，且可通过快照兜底打开会话', async () => {
    const onSelectSession = vi.fn();
    const session = {
      ...createSession('orphan', 3, 'owner/repo-gone', '2026-08-26T00:00:00.000Z'),
      repoSnapshot: {
        ownerLogin: 'owner',
        ownerAvatarUrl: 'https://example.com/gone-avatar.png',
        htmlUrl: 'https://github.com/owner/repo-gone',
        description: 'gone description',
        language: 'Rust',
      },
    };
    await saveSession(session);

    renderSheet(
      <GlobalChatHistorySheet isOpen onClose={() => {}} onSelectSession={onSelectSession} />,
    );

    expect(await screen.findByText('已取消 Star')).toBeInTheDocument();
    fireEvent.click(screen.getByTitle('进入 owner/repo-gone 的会话'));

    expect(onSelectSession).toHaveBeenCalledTimes(1);
    const [fallbackRepository] = onSelectSession.mock.calls[0];
    expect(fallbackRepository).toMatchObject({
      id: 3,
      full_name: 'owner/repo-gone',
      html_url: 'https://github.com/owner/repo-gone',
      description: 'gone description',
      language: 'Rust',
      owner: { login: 'owner', avatar_url: 'https://example.com/gone-avatar.png' },
    });
  });

  it('按当前登录账号过滤带标记的会话，无标记的旧会话始终可见', async () => {
    storeUser = { id: 1, login: 'current-user' };
    await saveSession(
      createSession('mine', 1, 'owner/repo-one', '2026-08-26T00:00:00.000Z', 'current-user'),
    );
    await saveSession(
      createSession('theirs', 2, 'owner/repo-two', '2026-08-25T00:00:00.000Z', 'other-user', '2'),
    );
    await saveSession({
      ...createSession('legacy', 3, 'owner/repo-three', '2026-08-24T00:00:00.000Z', 'current-user'),
      accountId: undefined,
    });
    await saveSession({
      ...createSession('untagged', 4, 'owner/repo-four', '2026-08-23T00:00:00.000Z'),
      accountId: undefined,
      accountLogin: undefined,
    });

    renderSheet(<GlobalChatHistorySheet isOpen onClose={() => {}} onSelectSession={() => {}} />);

    expect(await screen.findByTitle('进入 owner/repo-one 的会话')).toBeTruthy();
    expect(screen.getByTitle('进入 owner/repo-three 的会话')).toBeTruthy();
    expect(screen.queryByTitle('进入 owner/repo-two 的会话')).toBeNull();
    expect(screen.queryByTitle('进入 owner/repo-four 的会话')).toBeNull();
  });

  it('搜索无结果但还有更多分页时，加载下一页直到命中', async () => {
    const observers: Array<{ cb: IntersectionObserverCallback }> = [];
    class MockIntersectionObserver {
      cb: IntersectionObserverCallback;
      constructor(cb: IntersectionObserverCallback) {
        this.cb = cb;
        observers.push(this);
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    Object.defineProperty(window, 'IntersectionObserver', {
      configurable: true,
      value: MockIntersectionObserver,
    });

    for (let i = 0; i < 55; i += 1) {
      await saveSession(
        createSession(
          `s${i}`,
          1,
          'owner/repo-one',
          `2026-08-24T00:00:${String(i % 60).padStart(2, '0')}.${String(i).padStart(3, '0')}Z`,
        ),
      );
    }
    const deep = createSession('deep', 1, 'owner/repo-one', '2026-01-01T00:00:00.000Z');
    deep.title = 'deep-buried-target';
    await saveSession(deep);

    renderSheet(<GlobalChatHistorySheet isOpen onClose={() => {}} onSelectSession={() => {}} />);
    await screen.findAllByTitle('进入 owner/repo-one 的会话');

    fireEvent.change(screen.getByLabelText('搜索问答历史'), {
      target: { value: 'deep-buried-target' },
    });
    expect(screen.queryByTitle('进入 owner/repo-one 的会话')).toBeNull();

    // 深层会话不在前 50 条里：搜索为空但仍有更多分页，哨兵必须能继续加载。
    await waitFor(() => expect(observers.length).toBeGreaterThan(0));
    // 深层会话不在前 50 条里：搜索为空但仍有更多分页，哨兵必须能继续加载。
    for (
      let round = 0;
      round < 3 && screen.queryByTitle('进入 owner/repo-one 的会话') === null;
      round += 1
    ) {
      const observer = observers[observers.length - 1];
      await act(async () => {
        observer.cb(
          [{ isIntersecting: true } as IntersectionObserverEntry],
          {} as IntersectionObserver,
        );
      });
      await screen.findByTitle('进入 owner/repo-one 的会话', {}, { timeout: 3000 });
    }
    expect(screen.queryByTitle('进入 owner/repo-one 的会话')).not.toBeNull();
    Object.defineProperty(window, 'IntersectionObserver', { configurable: true, value: undefined });
  });

  it('refresh purges empty sessions older than one hour but keeps non-empty sessions', async () => {
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    await saveSession(createSession('empty', 1, 'owner/repo-one', old), false);
    await saveSession(createSession('with-message', 2, 'owner/repo-two', old), true);

    renderSheet(<GlobalChatHistorySheet isOpen onClose={() => {}} onSelectSession={() => {}} />);

    expect(await screen.findByTitle('进入 owner/repo-two 的会话')).toBeInTheDocument();
    expect(screen.queryByTitle('进入 owner/repo-one 的会话')).toBeNull();
    await expect(
      repositoryChatStorage.getSession('empty', { accountId: '1', accountLogin: 'current-user' }),
    ).resolves.toBeNull();
  });

  it('catches delete errors, preserves session list, and displays an error toast', async () => {
    await saveSession(createSession('s-err', 1, 'owner/repo-one', '2026-08-26T00:00:00.000Z'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const softDeleteSpy = vi
      .spyOn(repositoryChatStorage, 'softDeleteSession')
      .mockRejectedValueOnce(new Error('IndexedDB write failed'));

    try {
      renderSheet(<GlobalChatHistorySheet isOpen onClose={() => {}} onSelectSession={() => {}} />);
      await screen.findByTitle('进入 owner/repo-one 的会话');

      fireEvent.click(screen.getByRole('button', { name: /删除.*title-s-err/ }));

      await waitFor(() => expect(softDeleteSpy).toHaveBeenCalledTimes(1));
      expect(await screen.findByText('无法删除该对话会话，请重试。')).toBeInTheDocument();
      expect(screen.getByTitle('进入 owner/repo-one 的会话')).toBeInTheDocument();
    } finally {
      softDeleteSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it('launches a new Global RAG Chat session when clicking New Global Chat', async () => {
    const onSelectSession = vi.fn();
    renderSheet(
      <GlobalChatHistorySheet isOpen onClose={() => {}} onSelectSession={onSelectSession} />,
    );

    const newGlobalButton = await screen.findByRole('button', { name: '新建全库问答' });
    const heading = screen.getByRole('heading', { name: /问答历史/ });
    const searchInput = screen.getByLabelText('搜索问答历史');
    // 按钮位于搜索工具行中，与标题/关闭按钮分离，避免右上角布局拥挤。
    expect(heading.parentElement?.contains(newGlobalButton)).toBe(false);
    expect(newGlobalButton.parentElement?.contains(searchInput)).toBe(true);

    fireEvent.click(newGlobalButton);

    expect(onSelectSession).toHaveBeenCalledWith(
      expect.objectContaining({ id: 0 }),
      '__new_global_chat__',
    );
  });
});

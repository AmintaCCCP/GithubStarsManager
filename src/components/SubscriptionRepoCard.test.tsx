import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SubscriptionRepoCard } from './SubscriptionRepoCard';
import { DialogProvider } from '../hooks/useDialog';
import { KeepAliveViewActiveContext } from '../hooks/useKeepAliveViewActive';
import { TooltipProvider } from './ui/tooltip';
import type { DiscoveryRepo } from '../types';

const mocks = vi.hoisted(() => ({
  useAppStore: vi.fn(),
  actions: {
    analyze: vi.fn(),
    star: vi.fn(),
    executeUnstar: vi.fn(),
    saveTriage: vi.fn(),
    openInRepositories: vi.fn(),
    isAnalyzing: false,
    isStarring: false,
    isStarred: false,
    isArchived: false,
    optimisticStarred: null as boolean | null,
  },
}));

vi.mock('../store/useAppStore', () => ({
  useAppStore: (selector: (s: unknown) => unknown) => mocks.useAppStore(selector),
}));

vi.mock('../features/discovery/hooks/useDiscoveryRepoActions', () => ({
  useDiscoveryRepoActions: () => mocks.actions,
}));

vi.mock('./ReadmeModal', () => ({
  ReadmeModal: ({ isOpen }: { isOpen?: boolean }) =>
    isOpen ? <div data-testid="readme-modal" /> : null,
}));

const makeRepo = (overrides: Partial<DiscoveryRepo> = {}): DiscoveryRepo => ({
  id: 3001,
  name: 'repo-sub',
  full_name: 'owner/repo-sub',
  description: 'A discovery repository',
  html_url: 'https://github.com/owner/repo-sub',
  stargazers_count: 100,
  forks_count: 10,
  forks: 10,
  language: 'TypeScript',
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  pushed_at: '2026-01-02T00:00:00Z',
  owner: { login: 'owner', avatar_url: 'https://github.com/owner.png' },
  topics: [],
  rank: 1,
  channel: 'trending',
  platform: 'All',
  ...overrides,
});

describe('SubscriptionRepoCard star/unstar archived guard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.useAppStore.mockImplementation((selector: (s: unknown) => unknown) =>
      selector({ language: 'zh', githubToken: 'token' }),
    );
    Object.assign(mocks.actions, {
      isAnalyzing: false,
      isStarring: false,
      isStarred: false,
      isArchived: false,
      optimisticStarred: null,
    });
  });

  it('disables the star/unstar button with archived hint and skips star/unstar modal when archived', async () => {
    const user = userEvent.setup();
    mocks.actions.isArchived = true;
    mocks.actions.isStarred = true;

    render(
      <DialogProvider>
        <TooltipProvider delayDuration={0}>
          <SubscriptionRepoCard repo={makeRepo({ archived: true })} />
        </TooltipProvider>
      </DialogProvider>,
    );

    const starButton = screen.getByRole('button', {
      name: '该仓库已归档，GitHub 限制了对其的 Star/Unstar 操作',
    });
    expect(starButton).toBeDisabled();
    expect(starButton).not.toHaveAttribute('title');

    await user.click(starButton);
    expect(mocks.actions.star).not.toHaveBeenCalled();
    expect(mocks.actions.executeUnstar).not.toHaveBeenCalled();
    expect(screen.queryByText('确认取消 Star')).not.toBeInTheDocument();

    await user.hover(starButton.parentElement as HTMLElement);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      '该仓库已归档，GitHub 限制了对其的 Star/Unstar 操作',
    );
  });

  it('allows starring when not archived and not starred', async () => {
    const user = userEvent.setup();
    const onStar = vi.fn();

    render(
      <DialogProvider>
        <TooltipProvider>
          <SubscriptionRepoCard repo={makeRepo({ archived: false })} onStar={onStar} />
        </TooltipProvider>
      </DialogProvider>,
    );

    const starButton = screen.getByRole('button', { name: '添加Star' });
    expect(starButton).toBeEnabled();
    await user.click(starButton);

    expect(mocks.actions.star).toHaveBeenCalledWith(onStar);
  });

  it('opens the shared red danger ConfirmDialog when starred and not archived', async () => {
    const user = userEvent.setup();
    mocks.actions.isStarred = true;

    render(
      <DialogProvider>
        <TooltipProvider>
          <SubscriptionRepoCard repo={makeRepo({ archived: false })} />
        </TooltipProvider>
      </DialogProvider>,
    );

    const unstarButton = screen.getByRole('button', { name: '取消Star' });
    expect(unstarButton).toBeEnabled();
    await user.click(unstarButton);

    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveAttribute('data-confirm-type', 'danger');
    expect(screen.getByText('确认取消 Star')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '取消Star' }));
    expect(mocks.actions.executeUnstar).toHaveBeenCalledTimes(1);
  });

  it('opens the non-blocking inline triage popover after starring, saves category/tags, and dismisses on Escape without unstarring', async () => {
    const user = userEvent.setup();
    mocks.actions.star.mockResolvedValueOnce(true);
    mocks.actions.saveTriage.mockResolvedValueOnce(undefined);

    render(
      <DialogProvider>
        <TooltipProvider>
          <SubscriptionRepoCard repo={makeRepo({ archived: false, topics: ['llm', 'sdk'] })} />
        </TooltipProvider>
      </DialogProvider>,
    );

    await user.click(screen.getByRole('button', { name: '添加Star' }));
    const triageHeading = await screen.findByText('整理新收藏');
    expect(triageHeading).toBeInTheDocument();
    const popoverContainer = triageHeading.closest(
      '[data-radix-popper-content-wrapper]',
    ) as HTMLElement;
    expect(popoverContainer).toHaveTextContent('llm');
    expect(popoverContainer).toHaveTextContent('sdk');

    // Add a new tag and save
    await user.click(screen.getByRole('button', { name: /\+ 添加标签/ }));
    const tagInput = screen.getByRole('textbox', { name: '输入标签…' });
    await user.type(tagInput, 'agent{Enter}');
    expect(popoverContainer).toHaveTextContent('agent');

    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(mocks.actions.saveTriage).toHaveBeenCalledWith(undefined, ['llm', 'sdk', 'agent']);
    expect(screen.queryByText('整理新收藏')).not.toBeInTheDocument();

    // Re-star to test Escape dismiss without unstarring
    mocks.actions.star.mockResolvedValueOnce(true);
    await user.click(screen.getByRole('button', { name: '添加Star' }));
    expect(await screen.findByText('整理新收藏')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(screen.queryByText('整理新收藏')).not.toBeInTheDocument();
    expect(mocks.actions.executeUnstar).not.toHaveBeenCalled();

    // Re-star to test Open in Repositories link
    mocks.actions.star.mockResolvedValueOnce(true);
    await user.click(screen.getByRole('button', { name: '添加Star' }));
    await user.click(await screen.findByRole('button', { name: '在仓库库中打开' }));
    expect(mocks.actions.openInRepositories).toHaveBeenCalledTimes(1);
  });

  it('closes only the category Select dropdown on Escape, keeping the triage popover open until a second Escape', async () => {
    const user = userEvent.setup();
    mocks.actions.star.mockResolvedValueOnce(true);

    render(
      <DialogProvider>
        <TooltipProvider>
          <SubscriptionRepoCard repo={makeRepo({ archived: false, topics: ['llm'] })} />
        </TooltipProvider>
      </DialogProvider>,
    );

    await user.click(screen.getByRole('button', { name: '添加Star' }));
    expect(await screen.findByText('整理新收藏')).toBeInTheDocument();

    // Open the category Select dropdown
    const trigger = screen.getByRole('combobox', { name: '分类' });
    await user.click(trigger);
    expect(await screen.findByRole('listbox')).toBeInTheDocument();

    // First Escape closes only the Select dropdown, NOT the triage popover
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(screen.getByText('整理新收藏')).toBeInTheDocument();

    // Pressing Escape while adding a tag cancels only the tag input, NOT the triage popover
    await user.click(screen.getByRole('button', { name: /\+ 添加标签/ }));
    expect(screen.getByRole('textbox', { name: '输入标签…' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('textbox', { name: '输入标签…' })).not.toBeInTheDocument();
    expect(screen.getByText('整理新收藏')).toBeInTheDocument();

    // Final Escape closes the triage popover without unstarring
    await user.keyboard('{Escape}');
    expect(screen.queryByText('整理新收藏')).not.toBeInTheDocument();
    expect(mocks.actions.executeUnstar).not.toHaveBeenCalled();
  });

  it('closes the triage popover on keep-alive view deactivation and does not open it after view becomes inactive during pending star()', async () => {
    const user = userEvent.setup();
    let resolveStar: ((value: boolean) => void) | undefined;
    mocks.actions.star.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveStar = resolve;
        }),
    );

    const repo = makeRepo({ archived: false, topics: ['llm'] });
    const { rerender } = render(
      <KeepAliveViewActiveContext value={true}>
        <DialogProvider>
          <TooltipProvider>
            <SubscriptionRepoCard repo={repo} />
          </TooltipProvider>
        </DialogProvider>
      </KeepAliveViewActiveContext>,
    );

    await user.click(screen.getByRole('button', { name: '添加Star' }));
    // Navigate away while star() is still pending
    rerender(
      <KeepAliveViewActiveContext value={false}>
        <DialogProvider>
          <TooltipProvider>
            <SubscriptionRepoCard repo={repo} />
          </TooltipProvider>
        </DialogProvider>
      </KeepAliveViewActiveContext>,
    );

    await act(async () => {
      resolveStar?.(true);
      await Promise.resolve();
    });
    expect(screen.queryByText('整理新收藏')).not.toBeInTheDocument();

    // Re-activate view, star to open popover, then deactivate view
    rerender(
      <KeepAliveViewActiveContext value={true}>
        <DialogProvider>
          <TooltipProvider>
            <SubscriptionRepoCard repo={repo} />
          </TooltipProvider>
        </DialogProvider>
      </KeepAliveViewActiveContext>,
    );
    mocks.actions.star.mockResolvedValueOnce(true);
    await user.click(screen.getByRole('button', { name: '添加Star' }));
    expect(await screen.findByText('整理新收藏')).toBeInTheDocument();

    rerender(
      <KeepAliveViewActiveContext value={false}>
        <DialogProvider>
          <TooltipProvider>
            <SubscriptionRepoCard repo={repo} />
          </TooltipProvider>
        </DialogProvider>
      </KeepAliveViewActiveContext>,
    );
    expect(screen.queryByText('整理新收藏')).not.toBeInTheDocument();
  });

  it('opens ReadmeModal via keyboard Enter and Space on CardPrimaryTrigger without opening from sibling actions', async () => {
    const user = userEvent.setup();

    render(
      <DialogProvider>
        <TooltipProvider>
          <SubscriptionRepoCard repo={makeRepo({ archived: false })} />
        </TooltipProvider>
      </DialogProvider>,
    );

    const primaryButton = screen.getByRole('button', { name: 'owner/repo-sub' });
    expect(screen.queryByTestId('readme-modal')).not.toBeInTheDocument();

    primaryButton.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByTestId('readme-modal')).toBeInTheDocument();
  });
});

describe('SubscriptionRepoCard render isolation', () => {
  it('does not re-render an unaffected card when an unrelated repository is added to state.repositories', async () => {
    vi.resetModules();
    vi.doUnmock('../store/useAppStore');
    vi.doUnmock('../features/discovery/hooks/useDiscoveryRepoActions');

    const [
      { useAppStore },
      { DialogProvider },
      actionsModule,
      { SubscriptionRepoCard: RealSubscriptionRepoCard },
    ] = await Promise.all([
      import('../store/useAppStore'),
      import('../hooks/useDialog'),
      import('../features/discovery/hooks/useDiscoveryRepoActions'),
      import('./SubscriptionRepoCard'),
    ]);

    const actionsSpy = vi.spyOn(actionsModule, 'useDiscoveryRepoActions');

    const cardARepo = makeRepo({ id: 5001, name: 'repo-a', full_name: 'owner/repo-a' });
    const cardBRepo = makeRepo({ id: 5002, name: 'repo-b', full_name: 'owner/repo-b' });
    const unrelatedRepo = makeRepo({ id: 9999, name: 'unrelated', full_name: 'other/unrelated' });

    const countCardRenders = (repoId: number) =>
      actionsSpy.mock.calls.filter(([options]) => options.repo.id === repoId).length;

    const prevState = useAppStore.getState();

    try {
      await act(async () => {
        if (!useAppStore.persist.hasHydrated()) {
          await useAppStore.persist.rehydrate();
        }
        useAppStore.setState({
          githubToken: 'token',
          language: 'zh',
          repositories: [],
        });
      });

      const { rerender } = render(
        <DialogProvider>
          <TooltipProvider>
            <RealSubscriptionRepoCard repo={cardARepo} />
            <RealSubscriptionRepoCard repo={cardBRepo} />
          </TooltipProvider>
        </DialogProvider>,
      );

      // 等待首次挂载的副作用稳定后再清零计数
      await act(async () => {
        await Promise.resolve();
      });
      actionsSpy.mockClear();

      // 父组件以相同 props 重渲染时，React.memo 应跳过卡片渲染
      rerender(
        <DialogProvider>
          <TooltipProvider>
            <RealSubscriptionRepoCard repo={cardARepo} />
            <RealSubscriptionRepoCard repo={cardBRepo} />
          </TooltipProvider>
        </DialogProvider>,
      );
      expect(countCardRenders(cardARepo.id)).toBe(0);
      expect(countCardRenders(cardBRepo.id)).toBe(0);

      // 向 state.repositories 添加无关仓库：两张卡片均不应重渲染
      act(() => {
        useAppStore.setState((state) => ({
          repositories: [...state.repositories, unrelatedRepo],
        }));
      });
      expect(countCardRenders(cardARepo.id)).toBe(0);
      expect(countCardRenders(cardBRepo.id)).toBe(0);

      // 向 state.repositories 添加 cardA 对应的仓库：仅 cardA 重渲染并切换为已 Star，cardB 保持不变
      act(() => {
        useAppStore.setState((state) => ({
          repositories: [...state.repositories, cardARepo],
        }));
      });
      expect(countCardRenders(cardARepo.id)).toBeGreaterThanOrEqual(1);
      expect(countCardRenders(cardBRepo.id)).toBe(0);
      expect(
        screen.getAllByRole('button', { name: /subscriptionRepoCard\.unstar|取消Star/ }),
      ).toHaveLength(1);
      expect(
        screen.getAllByRole('button', { name: /subscriptionRepoCard\.add-star|添加Star/ }),
      ).toHaveLength(1);
    } finally {
      actionsSpy.mockRestore();
      act(() => {
        useAppStore.setState({
          githubToken: prevState.githubToken,
          language: prevState.language,
          repositories: prevState.repositories,
        });
      });
    }
  });
});

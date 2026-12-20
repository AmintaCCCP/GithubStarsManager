import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SubscriptionRepoCard } from './SubscriptionRepoCard';
import { TooltipProvider } from './ui/tooltip';
import type { DiscoveryRepo } from '../types';

const mocks = vi.hoisted(() => ({
  useAppStore: vi.fn(),
  actions: {
    analyze: vi.fn(),
    star: vi.fn(),
    executeUnstar: vi.fn(),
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
  ReadmeModal: () => null,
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
      selector({ language: 'zh', githubToken: 'token' }));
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
      <TooltipProvider delayDuration={0}>
        <SubscriptionRepoCard repo={makeRepo({ archived: true })} />
      </TooltipProvider>,
    );

    const starButton = screen.getByRole('button', { name: '该仓库已归档，GitHub 限制了对其的 Star/Unstar 操作' });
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
      <TooltipProvider>
        <SubscriptionRepoCard repo={makeRepo({ archived: false })} onStar={onStar} />
      </TooltipProvider>,
    );

    const starButton = screen.getByRole('button', { name: '添加Star' });
    expect(starButton).toBeEnabled();
    await user.click(starButton);

    expect(mocks.actions.star).toHaveBeenCalledWith(onStar);
  });

  it('opens the unstar confirm modal when starred and not archived', async () => {
    const user = userEvent.setup();
    mocks.actions.isStarred = true;

    render(
      <TooltipProvider>
        <SubscriptionRepoCard repo={makeRepo({ archived: false })} />
      </TooltipProvider>,
    );

    const unstarButton = screen.getByRole('button', { name: '取消Star' });
    expect(unstarButton).toBeEnabled();
    await user.click(unstarButton);

    expect(screen.getByText('确认取消 Star')).toBeInTheDocument();
  });
});

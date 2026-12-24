import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ChatHeader } from './ChatHeader';
import type { Repository } from '../../../types';
import type { RepositoryChatSession } from '../../../types/repositoryChat';

const repository = {
  id: 1,
  name: 'repo',
  full_name: 'owner/repo',
  html_url: 'https://github.com/owner/repo',
  owner: { login: 'owner', avatar_url: 'https://example.com/avatar.png' },
} as unknown as Repository;

const session: RepositoryChatSession = {
  id: 'session-1',
  repoId: 1,
  accountId: '1',
  repoFullName: 'owner/repo',
  sourceRefSha: 'abcdef1234567890',
  title: 'Test session',
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};

const renderHeader = (
  overrides: {
    isSending?: boolean;
    isLoading?: boolean;
    onNew?: () => void;
    onDelete?: () => void;
  } = {},
) =>
  render(
    <ChatHeader
      repository={repository}
      session={session}
      fullscreen={false}
      historyOpen={false}
      isSending={overrides.isSending}
      isLoading={overrides.isLoading}
      onNew={overrides.onNew ?? vi.fn()}
      onToggleHistory={vi.fn()}
      onToggleFullscreen={vi.fn()}
      onOpenGithub={vi.fn()}
      onExport={vi.fn()}
      onSettings={vi.fn()}
      onDelete={overrides.onDelete ?? vi.fn()}
    />,
  );

describe('ChatHeader', () => {
  it('disables New chat with a stop-first tooltip while a turn is sending', () => {
    const onNew = vi.fn();
    renderHeader({ isSending: true, onNew });

    const newChatButton = screen.getByRole('button', { name: '新建会话' });
    expect(newChatButton).toBeDisabled();
    expect(newChatButton).toHaveAttribute('title', '请先停止生成');

    fireEvent.click(newChatButton);
    expect(onNew).not.toHaveBeenCalled();
  });

  it('disables New chat while sessions are loading', () => {
    renderHeader({ isLoading: true });

    expect(screen.getByRole('button', { name: '新建会话' })).toBeDisabled();
  });

  it('re-enables New chat when idle', () => {
    const onNew = vi.fn();
    renderHeader({ isSending: false, isLoading: false, onNew });

    const newChatButton = screen.getByRole('button', { name: '新建会话' });
    expect(newChatButton).toBeEnabled();
    expect(newChatButton).not.toHaveAttribute('title');

    fireEvent.click(newChatButton);
    expect(onNew).toHaveBeenCalledOnce();
  });

  it('disables Delete conversation with a stop-first tooltip while sending', async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn();
    renderHeader({ isSending: true, onDelete });

    await user.click(screen.getByRole('button', { name: '更多操作' }));

    const deleteItem = await screen.findByRole('menuitem', { name: '删除会话' });
    expect(deleteItem).toHaveAttribute('data-disabled');
    expect(deleteItem).toHaveAttribute('title', '请先停止生成');
    expect(deleteItem.parentElement).toHaveAttribute('role', 'none');
    expect(onDelete).not.toHaveBeenCalled();
  });
});

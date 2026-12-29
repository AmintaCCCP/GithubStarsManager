import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { RepositoryChatHistoryPanel } from './RepositoryChatHistoryPanel';
import type { RepositoryChatSession } from '../types/repositoryChat';

const session: RepositoryChatSession = {
  id: 'session-1',
  repoId: 1,
  accountId: '42',
  repoFullName: 'owner/repo',
  sourceRefSha: 'abcdef1234567890',
  title: 'Original title',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

describe('RepositoryChatHistoryPanel', () => {
  it('does not submit a rename while an IME composition is active', () => {
    const onRename = vi.fn();
    render(
      <RepositoryChatHistoryPanel
        sessions={[session]}
        language="en"
        onSelect={() => {}}
        onDelete={() => {}}
        onRename={onRename}
      />,
    );

    fireEvent.doubleClick(screen.getByRole('button', { name: 'Original title' }));
    const input = screen.getByLabelText(/对话标题|Conversation title/i);
    expect(input).toHaveValue('Original title');
    expect(input).toHaveAttribute('placeholder');
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(onRename).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onRename).toHaveBeenCalledWith(session.id, 'Original title');
  });

  it('keeps the rename gesture available while selection is disabled', () => {
    render(
      <RepositoryChatHistoryPanel
        sessions={[session]}
        language="en"
        disabled
        onSelect={() => {}}
        onDelete={() => {}}
        onRename={() => {}}
      />,
    );

    const row = screen.getByRole('button', { name: 'Original title' });
    fireEvent.doubleClick(row);

    expect(screen.getByDisplayValue('Original title')).toBeInTheDocument();
  });

  it('shows clear search button when query is non-empty, restores all sessions, and refocuses input', () => {
    const secondSession: RepositoryChatSession = {
      ...session,
      id: 'session-2',
      title: 'Second conversation',
    };

    render(
      <RepositoryChatHistoryPanel
        sessions={[session, secondSession]}
        language="en"
        onSelect={() => {}}
        onDelete={() => {}}
        onRename={() => {}}
      />,
    );

    const searchInput = screen.getByLabelText(
      /搜索当前仓库的历史会话|Search repository chat history/,
    ) as HTMLInputElement;
    expect(screen.queryByRole('button', { name: /清除搜索|Clear search/ })).toBeNull();

    fireEvent.change(searchInput, { target: { value: 'Second' } });
    expect(screen.queryByRole('button', { name: 'Original title' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Second conversation' })).toBeInTheDocument();

    const clearButton = screen.getByRole('button', { name: /清除搜索|Clear search/ });
    fireEvent.click(clearButton);

    expect(searchInput.value).toBe('');
    expect(document.activeElement).toBe(searchInput);
    expect(screen.queryByRole('button', { name: /清除搜索|Clear search/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Original title' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Second conversation' })).toBeInTheDocument();
  });
});

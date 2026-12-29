import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import RepositoryChatSheet from './RepositoryChatSheet';
import { assertUniqueNamedLandmarks } from '../test/landmarkHeadingHelpers';
import { KeepAliveViewActiveContext } from '../hooks/useKeepAliveViewActive';
import { NAVIGATE_SETTINGS_TAB_EVENT, PENDING_SETTINGS_TAB_KEY } from '../hooks/useWebHashRouting';
import { DialogProvider } from '../hooks/useDialog';
import { useAppStore } from '../store/useAppStore';
import {
  useRepositoryChat,
  type RepositoryChatErrorKind,
} from '../features/repository-chat/hooks/useRepositoryChat';
import { useRepositoryChatSessions } from '../features/repository-chat/hooks/useRepositoryChatSessions';
import { noVerifiedSummaryResponse } from '../services/repositoryChatService';
import type { Repository } from '../types';
import type { RepositoryChatMessage, RepositoryChatSession } from '../types/repositoryChat';

vi.mock('../store/useAppStore', () => ({ useAppStore: vi.fn() }));
vi.mock('../features/repository-chat/hooks/useRepositoryChat', () => ({
  useRepositoryChat: vi.fn(),
}));
vi.mock('../features/repository-chat/hooks/useRepositoryChatSessions', () => ({
  useRepositoryChatSessions: vi.fn(),
}));

const repository = {
  id: 1,
  name: 'repo',
  full_name: 'owner/repo',
  html_url: 'https://github.com/owner/repo',
  owner: { login: 'owner', avatar_url: 'https://example.com/avatar.png' },
  topics: [],
} as unknown as Repository;

const session = (id: string): RepositoryChatSession => ({
  id,
  repoId: repository.id,
  accountId: '1',
  repoFullName: repository.full_name,
  sourceRefSha: 'abcdef1234567890',
  title: id,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
});

const userMessage: RepositoryChatMessage = {
  id: 'message-1',
  sessionId: 'session-a',
  role: 'user',
  content: 'Original question',
  status: 'complete',
  evidenceIds: [],
  createdAt: '2026-11-01T00:00:00.000Z',
};

const answerMessage: RepositoryChatMessage = {
  ...userMessage,
  id: 'message-2',
  role: 'assistant',
  content: 'Answer `/src/a.ts - 12-34`',
};

let activeSession: RepositoryChatSession | null;
let sessionError: string | null;
let chatError: string | null;
let chatErrorKind: RepositoryChatErrorKind | null;
let messages: RepositoryChatMessage[];
let isSending: boolean;
const stop = vi.fn();
const loadEvidence = vi.fn();
const setCurrentViewMock = vi.fn();

const mockHooks = () => {
  vi.mocked(useRepositoryChatSessions).mockReturnValue({
    sessions: [session('session-a'), session('session-b')],
    activeSession,
    messages,
    isLoading: false,
    error: sessionError,
    refresh: vi.fn(),
    createSession: vi.fn(),
    selectSession: vi.fn(),
    deleteSession: vi.fn(),
    finalizeDeletedSession: vi.fn(),
    restoreSession: vi.fn(),
    renameSession: vi.fn(),
    startDraft: vi.fn(),
    updateSession: vi.fn(),
    setMessages: vi.fn(),
  });
  vi.mocked(useRepositoryChat).mockReturnValue({
    canChat: true,
    unavailableKind: null,
    unavailableReason: '',
    isSending,
    error: chatError,
    errorKind: chatErrorKind,
    toolEvents: [],
    evidenceById: {},
    feedbackById: {},
    loadEvidence,
    send: vi.fn(),
    stop,
    retry: vi.fn(),
    regenerate: vi.fn(),
    editAndResend: vi.fn(),
    submitFeedback: vi.fn(),
  });
};

const renderSheet = () =>
  render(
    <DialogProvider>
      <RepositoryChatSheet isOpen onClose={vi.fn()} repository={repository} />
    </DialogProvider>,
  );

let currentView: 'repositories' | 'settings' = 'repositories';

describe('RepositoryChatSheet', () => {
  beforeEach(() => {
    Object.defineProperty(Element.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
    sessionStorage.clear();
    currentView = 'repositories';
    activeSession = session('session-a');
    sessionError = null;
    chatError = null;
    chatErrorKind = null;
    messages = [userMessage];
    isSending = false;
    stop.mockReset();
    loadEvidence.mockReset();
    setCurrentViewMock.mockReset();
    vi.mocked(useAppStore).mockImplementation(((
      selector: (state: {
        language: 'zh';
        currentView: 'repositories' | 'settings';
        setCurrentView: () => void;
        setSettingsReturnView: () => void;
        repositoryChatSettings: { layout: 'sheet'; taskDepth: 'default' };
        setRepositoryChatSettings: () => void;
      }) => unknown,
    ) =>
      selector({
        language: 'zh',
        currentView,
        setCurrentView: setCurrentViewMock,
        setSettingsReturnView: vi.fn(),
        repositoryChatSettings: { layout: 'sheet', taskDepth: 'default' },
        setRepositoryChatSettings: vi.fn(),
      })) as typeof useAppStore);
  });

  it('clears an edited question when switching sessions', async () => {
    mockHooks();
    const view = renderSheet();

    fireEvent.click(screen.getByLabelText('编辑问题'));
    expect(screen.getByLabelText('问题')).toHaveValue('Original question');

    activeSession = session('session-b');
    mockHooks();
    view.rerender(
      <DialogProvider>
        <RepositoryChatSheet isOpen onClose={vi.fn()} repository={repository} />
      </DialogProvider>,
    );

    await waitFor(() => expect(screen.getByLabelText('问题')).toHaveValue(''));
  });

  it('clears editing state when deleting the last active session', async () => {
    mockHooks();
    const view = renderSheet();

    fireEvent.click(screen.getByLabelText('编辑问题'));
    expect(screen.getByLabelText('取消编辑')).toBeInTheDocument();

    activeSession = null;
    messages = [];
    mockHooks();
    view.rerender(
      <DialogProvider>
        <RepositoryChatSheet isOpen onClose={vi.fn()} repository={repository} />
      </DialogProvider>,
    );

    await waitFor(() => expect(screen.queryByLabelText('取消编辑')).not.toBeInTheDocument());
  });

  it('keeps the draft intact when switching to settings and returning to repositories without sessionStorage', async () => {
    mockHooks();
    const view = renderSheet();
    const textarea = screen.getByLabelText('问题');
    fireEvent.change(textarea, { target: { value: 'Preserved draft' } });
    expect(textarea).toHaveValue('Preserved draft');

    // Simulate switching to Settings (sheet hides while staying mounted)
    currentView = 'settings';
    view.rerender(
      <DialogProvider>
        <RepositoryChatSheet isOpen onClose={vi.fn()} repository={repository} />
      </DialogProvider>,
    );
    expect(screen.queryByLabelText('问题')).not.toBeInTheDocument();
    expect(sessionStorage.getItem('gsm:repository-chat-return')).toBeNull();

    // Simulate returning to Repositories
    currentView = 'repositories';
    view.rerender(
      <DialogProvider>
        <RepositoryChatSheet isOpen onClose={vi.fn()} repository={repository} />
      </DialogProvider>,
    );
    await waitFor(() => expect(screen.getByLabelText('问题')).toHaveValue('Preserved draft'));
  });

  it('stops generation when Escape is pressed outside the textarea', async () => {
    isSending = true;
    mockHooks();
    renderSheet();

    fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' });

    await waitFor(() => expect(stop).toHaveBeenCalledOnce());
  });

  it('disables the composer when session loading failed', () => {
    sessionError = 'Unable to load sessions';
    messages = [];
    mockHooks();
    renderSheet();

    expect(screen.getByLabelText('问题')).toBeDisabled();
  });

  it('strips citations when evidence cannot be loaded for copy', async () => {
    messages = [answerMessage];
    loadEvidence.mockRejectedValue(new Error('evidence unavailable'));
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    mockHooks();
    renderSheet();

    fireEvent.click(screen.getByLabelText('复制回答'));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith('Answer'));
  });

  it('hides copy for the exact no-verified-summary fallback', () => {
    messages = [{ ...answerMessage, content: noVerifiedSummaryResponse('zh') }];
    mockHooks();
    renderSheet();

    expect(screen.queryByLabelText('复制回答')).not.toBeInTheDocument();
  });

  it('keeps copy when a valid answer mentions the fallback wording', () => {
    messages = [
      {
        ...answerMessage,
        content: `The fallback wording is: ${noVerifiedSummaryResponse('zh')}`,
      },
    ];
    mockHooks();
    renderSheet();

    expect(screen.getByLabelText('复制回答')).toBeInTheDocument();
  });

  it('suspends and preserves the draft via Sheet when KeepAliveViewActiveContext becomes false', async () => {
    mockHooks();
    const onClose = vi.fn();
    const { rerender } = render(
      <DialogProvider>
        <KeepAliveViewActiveContext value={true}>
          <RepositoryChatSheet isOpen onClose={onClose} repository={repository} />
        </KeepAliveViewActiveContext>
      </DialogProvider>,
    );

    const textarea = screen.getByLabelText('问题');
    fireEvent.change(textarea, { target: { value: 'Keep-alive draft' } });
    expect(textarea).toHaveValue('Keep-alive draft');

    rerender(
      <DialogProvider>
        <KeepAliveViewActiveContext value={false}>
          <RepositoryChatSheet isOpen onClose={onClose} repository={repository} />
        </KeepAliveViewActiveContext>
      </DialogProvider>,
    );

    expect(screen.queryByLabelText('问题')).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    rerender(
      <DialogProvider>
        <KeepAliveViewActiveContext value={true}>
          <RepositoryChatSheet isOpen onClose={onClose} repository={repository} />
        </KeepAliveViewActiveContext>
      </DialogProvider>,
    );

    await waitFor(() => expect(screen.getByLabelText('问题')).toHaveValue('Keep-alive draft'));
  });

  it('allows copying non-empty aborted replies and hides copy for empty aborted replies', async () => {
    messages = [
      userMessage,
      {
        ...answerMessage,
        id: 'aborted-partial',
        status: 'aborted',
        content: 'Partial answer content',
      },
    ];
    loadEvidence.mockResolvedValue({});
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    mockHooks();
    const view = renderSheet();

    fireEvent.click(screen.getByLabelText('复制回答'));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('Partial answer content'));

    messages = [
      userMessage,
      { ...answerMessage, id: 'aborted-empty', status: 'aborted', content: '' },
    ];
    mockHooks();
    view.rerender(
      <DialogProvider>
        <RepositoryChatSheet isOpen onClose={vi.fn()} repository={repository} />
      </DialogProvider>,
    );
    expect(screen.queryByLabelText('复制回答')).not.toBeInTheDocument();
  });

  it('disables header New chat while a turn is sending', () => {
    isSending = true;
    mockHooks();
    renderSheet();

    const newChatButton = screen.getByRole('button', { name: '新建会话' });
    expect(newChatButton).toBeDisabled();
    expect(newChatButton).toHaveAttribute('title', '请先停止生成');
  });

  it('dispatches NAVIGATE_SETTINGS_TAB_EVENT for general settings when Update token is clicked on GitHub auth error', () => {
    messages = [
      userMessage,
      { ...answerMessage, id: 'err-1', status: 'error', content: '回答生成失败，请重试。' },
    ];
    chatError = 'GitHub Token 已过期或无效。请在通用设置中更新 Token 后重试。';
    chatErrorKind = 'github_auth';
    mockHooks();
    renderSheet();

    const dispatched: Array<{ tab?: string }> = [];
    const listener = (event: Event) => {
      dispatched.push((event as CustomEvent<{ tab?: string }>).detail);
    };
    window.addEventListener(NAVIGATE_SETTINGS_TAB_EVENT, listener);
    try {
      fireEvent.click(screen.getByRole('button', { name: '更新 Token' }));
    } finally {
      window.removeEventListener(NAVIGATE_SETTINGS_TAB_EVENT, listener);
    }

    expect(sessionStorage.getItem(PENDING_SETTINGS_TAB_KEY)).toBe('general');
    expect(setCurrentViewMock).toHaveBeenCalledWith('settings');
    expect(dispatched).toEqual([{ tab: 'general' }]);
  });

  it('routes missing-github-token unavailable state to general settings with Configure GitHub Token button', () => {
    vi.mocked(useRepositoryChatSessions).mockReturnValue({
      sessions: [],
      activeSession: null,
      messages: [],
      isLoading: false,
      error: null,
      refresh: vi.fn(),
      createSession: vi.fn(),
      selectSession: vi.fn(),
      deleteSession: vi.fn(),
      finalizeDeletedSession: vi.fn(),
      restoreSession: vi.fn(),
      renameSession: vi.fn(),
      startDraft: vi.fn(),
      updateSession: vi.fn(),
      setMessages: vi.fn(),
    });
    vi.mocked(useRepositoryChat).mockReturnValue({
      canChat: false,
      unavailableKind: 'missing-github-token',
      unavailableReason: '需要有效的 GitHub Token。',
      isSending: false,
      error: null,
      errorKind: null,
      toolEvents: [],
      evidenceById: {},
      feedbackById: {},
      loadEvidence,
      send: vi.fn(),
      stop,
      retry: vi.fn(),
      regenerate: vi.fn(),
      editAndResend: vi.fn(),
      submitFeedback: vi.fn(),
    });
    renderSheet();

    const button = screen.getByRole('button', { name: '配置 GitHub Token' });
    fireEvent.click(button);

    expect(sessionStorage.getItem(PENDING_SETTINGS_TAB_KEY)).toBe('general');
    expect(setCurrentViewMock).toHaveBeenCalledWith('settings');
  });

  it('exposes a localized accessible name on the conversation history aside landmark', () => {
    const { baseElement } = renderSheet();
    const historyBtn = screen.getByRole('button', { name: /历史|History/i });
    fireEvent.click(historyBtn);

    const historyAside = screen.getByRole('complementary', {
      name: /对话历史|Conversation history/i,
    });
    expect(historyAside).toBeInTheDocument();
    assertUniqueNamedLandmarks(baseElement);
  });
});

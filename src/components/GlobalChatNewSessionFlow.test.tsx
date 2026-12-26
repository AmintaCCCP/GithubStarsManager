import React, { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GlobalChatHistorySheet } from './GlobalChatHistorySheet';
import RepositoryChatSheet from './RepositoryChatSheet';
import { DialogProvider } from '../hooks/useDialog';
import { repositoryChatStorage } from '../services/repositoryChatStorage';
import type { Repository } from '../types';

const storeMocks = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
}));

vi.mock('../store/useAppStore', () => ({
  useAppStore: Object.assign(
    (selector: (value: Record<string, unknown>) => unknown) => selector(storeMocks.state),
    { getState: () => storeMocks.state },
  ),
}));

const GlobalChatFlowHarness: React.FC = () => {
  const [historyOpen, setHistoryOpen] = useState(true);
  const [activeRepo, setActiveRepo] = useState<Repository | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);

  return (
    <DialogProvider>
      <GlobalChatHistorySheet
        isOpen={historyOpen}
        onClose={() => setHistoryOpen(false)}
        onSelectSession={(repository, selectedSessionId) => {
          setSessionId(selectedSessionId);
          setActiveRepo(repository);
          setHistoryOpen(false);
        }}
      />
      {activeRepo && (
        <RepositoryChatSheet
          isOpen
          repository={activeRepo}
          initialSessionId={sessionId}
          onBack={() => {
            setActiveRepo(null);
            setSessionId(null);
            setHistoryOpen(true);
          }}
          onClose={() => {
            setActiveRepo(null);
            setSessionId(null);
          }}
        />
      )}
    </DialogProvider>
  );
};

describe('Global chat new session end-to-end flow', () => {
  beforeEach(() => {
    window.localStorage.clear();
    Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined });
    Object.defineProperty(Element.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
    storeMocks.state = {
      language: 'zh',
      currentView: 'repositories',
      setCurrentView: vi.fn(),
      setSettingsReturnView: vi.fn(),
      user: { id: 101, login: 'tester' },
      githubToken: null,
      repositories: [],
      aiConfigs: [
        {
          id: 'ai-1',
          name: 'OpenAI',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: 'sk-test',
          model: 'gpt-4o-mini',
        },
      ],
      activeAIConfig: 'ai-1',
      embeddingConfigs: [],
      activeEmbeddingConfig: null,
      vectorSearchConfig: { enabled: false },
      repositoryChatSettings: {
        enabled: true,
        layout: 'sheet',
        taskDepth: 'default',
        retainSessionDays: 90,
        maxToolsPerTurn: 6,
        agentBudget: { maxRounds: 4, maxSeconds: 60 },
        enableAgentToolLoop: true,
        fastPath: true,
        streamingMode: 'auto',
      },
      setRepositoryChatSettings: vi.fn(),
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    storeMocks.state = {};
  });

  it('点击新建全库问答后结束加载、展示全库空态并使输入框可输入', async () => {
    const now = new Date().toISOString();
    await repositoryChatStorage.saveSession({
      id: 'existing-global-1',
      repoId: 0,
      scope: 'global',
      accountId: '101',
      accountLogin: 'tester',
      repoFullName: '__global_starred_library__',
      sourceRefSha: 'global',
      title: '历史全库问答',
      createdAt: now,
      updatedAt: now,
    });
    await repositoryChatStorage.saveMessage({
      id: 'existing-global-msg-1',
      sessionId: 'existing-global-1',
      role: 'user',
      content: '旧问题内容',
      status: 'complete',
      evidenceIds: [],
      createdAt: now,
    });

    render(<GlobalChatFlowHarness />);

    const newGlobalButton = await screen.findByRole('button', { name: '新建全库问答' });
    fireEvent.click(newGlobalButton);

    // 加载骨架屏应正常消失，而不是永久卡死。
    await waitFor(() => {
      expect(screen.queryByRole('status', { name: '正在恢复会话…' })).toBeNull();
    });

    // 展示全库问答空态欢迎说明与引导问题，不自动加载旧会话消息。
    expect(
      await screen.findByRole('button', {
        name: '我的星标库里有哪些适合自部署的轻量级监控或日志工具？',
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText('旧问题内容')).toBeNull();

    // 底部输入框可用，键入内容后发送按钮可用。
    const textarea = screen.getByLabelText('问题') as HTMLTextAreaElement;
    expect(textarea).toBeEnabled();
    fireEvent.change(textarea, { target: { value: '我的星标库里有哪些好用的 CLI 工具？' } });
    expect(textarea.value).toBe('我的星标库里有哪些好用的 CLI 工具？');
    expect(screen.getByRole('button', { name: '发送问题' })).toBeEnabled();
  });

  it('未配置 AI 服务时点击新建全库问答应结束加载并展示配置提示，而非卡死在加载态', async () => {
    storeMocks.state = {
      ...storeMocks.state,
      aiConfigs: [],
      activeAIConfig: null,
    };

    render(<GlobalChatFlowHarness />);

    const newGlobalButton = await screen.findByRole('button', { name: '新建全库问答' });
    fireEvent.click(newGlobalButton);

    await waitFor(() => {
      expect(screen.queryByRole('status', { name: '正在恢复会话…' })).toBeNull();
    });

    expect(await screen.findByRole('button', { name: '配置 AI 服务' })).toBeInTheDocument();
    expect(screen.getByLabelText('问题')).toBeDisabled();
  });
});

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MessageSquareText, Settings2 } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useT } from '../i18n/useT';
import type { Repository } from '../types';
import {
  GLOBAL_CHAT_NEW_SESSION_SENTINEL,
  GLOBAL_CHAT_REPO_ID,
  type RepositoryChatMessage,
  type RepositoryChatScope,
  type RepositoryChatSession,
  type ToolEvidence,
} from '../types/repositoryChat';
import {
  getExcludePersonalNotesFromRemoteAI,
  setExcludePersonalNotesFromRemoteAI,
  subscribeAIPrivacySettings,
} from '../services/aiPrivacySettings';
import { useAppStore } from '../store/useAppStore';
import { useDialog } from '../hooks/useDialog';
import { NAVIGATE_SETTINGS_TAB_EVENT, PENDING_SETTINGS_TAB_KEY } from '../hooks/useWebHashRouting';
import { safeWriteText } from '../utils/clipboardUtils';
import { useRepositoryChatSessions } from '../features/repository-chat/hooks/useRepositoryChatSessions';
import { useRepositoryChat } from '../features/repository-chat/hooks/useRepositoryChat';
import { useTurnStatusAnnouncement } from '../features/repository-chat/hooks/useTurnStatusAnnouncement';
import { ChatHeader } from '../features/repository-chat/components/ChatHeader';
import { Composer } from '../features/repository-chat/components/Composer';
import { EmptyState, MessageList } from '../features/repository-chat/components/MessageList';
import {
  formatAnswerForCopy,
  stripCitationsForCopy,
} from '../features/repository-chat/utils/citationUtils';
import { RepositoryChatHistoryPanel } from './RepositoryChatHistoryPanel';
import { Button } from './ui/button';
import { IconTooltipButton } from './ui/icon-tooltip';
import { InlineErrorState } from './ui/inline-error-state';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from './ui/sheet';
import { Skeleton } from './ui/skeleton';

interface RepositoryChatSheetProps {
  isOpen: boolean;
  onClose: () => void;
  onCloseAutoFocus?: () => void;
  repository: Repository;
  /** 从全局问答历史进入时，直接选中该会话。 */
  initialSessionId?: string | null;
  /** 从全局问答历史进入时，返回历史列表。 */
  onBack?: () => void;
}

const markdownForSession = (
  title: string,
  session: RepositoryChatSession,
  messages: RepositoryChatMessage[],
  evidenceById: Record<string, ToolEvidence>,
  sourcesHeading: string,
): string => {
  const header = `# ${title}\n\n- Source: \`${session.sourceRefSha}\`\n- Exported: ${new Date().toISOString()}\n`;
  const body = messages
    .map((message) => {
      if (message.role === 'user') return `## User\n\n${message.content}`;
      if (message.role !== 'assistant') return '';
      const evidences = message.evidenceIds.map((id) => evidenceById[id]).filter(Boolean);
      return `## Assistant\n\n${formatAnswerForCopy(message.content, evidences, sourcesHeading)}`;
    })
    .filter(Boolean)
    .join('\n\n');
  return `${header}\n${body}\n`;
};

const downloadMarkdown = (filename: string, content: string): void => {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/markdown;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
};

const RepositoryChatSheet: React.FC<RepositoryChatSheetProps> = ({
  isOpen,
  onClose,
  onCloseAutoFocus,
  repository,
  initialSessionId,
  onBack,
}) => {
  const {
    language,
    currentView,
    setCurrentView,
    setSettingsReturnView,
    repositoryChatSettings,
    setRepositoryChatSettings,
  } = useAppStore(
    useShallow((state) => ({
      language: state.language,
      currentView: state.currentView,
      setCurrentView: state.setCurrentView,
      setSettingsReturnView: state.setSettingsReturnView,
      repositoryChatSettings: state.repositoryChatSettings,
      setRepositoryChatSettings: state.setRepositoryChatSettings,
    })),
  );
  const isRepositoriesViewActive = currentView === undefined || currentView === 'repositories';
  const effectiveOpen = isOpen && isRepositoriesViewActive;
  const t = useT('chat');
  const { toast, toastUndo } = useDialog();
  const isGlobalOnlyRepo = repository.id === GLOBAL_CHAT_REPO_ID;
  const [chatScope, setChatScope] = useState<RepositoryChatScope>(() =>
    isGlobalOnlyRepo || initialSessionId === GLOBAL_CHAT_NEW_SESSION_SENTINEL
      ? 'global'
      : 'repository',
  );
  const [excludePersonalNotes, setExcludePersonalNotes] = useState<boolean>(() =>
    getExcludePersonalNotesFromRemoteAI(),
  );
  const [draft, setDraft] = useState('');
  const [showHistory, setShowHistory] = useState(false);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [isPinnedToBottom, setIsPinnedToBottom] = useState(true);
  const messageRegionRef = useRef<HTMLDivElement>(null);
  const shouldAnchorToUserRef = useRef(false);
  const previousActiveSessionIdRef = useRef<string | null>(null);

  useEffect(() => {
    setChatScope(
      repository.id === GLOBAL_CHAT_REPO_ID || initialSessionId === GLOBAL_CHAT_NEW_SESSION_SENTINEL
        ? 'global'
        : 'repository',
    );
  }, [initialSessionId, repository.id]);

  useEffect(() => {
    setExcludePersonalNotes(getExcludePersonalNotesFromRemoteAI());
    return subscribeAIPrivacySettings((settings) => {
      setExcludePersonalNotes(settings.excludePersonalNotesFromRemoteAI);
    });
  }, []);

  const isGlobalScope = chatScope === 'global';
  const startInDraft = initialSessionId === GLOBAL_CHAT_NEW_SESSION_SENTINEL;

  const {
    sessions,
    activeSession,
    messages,
    isLoading,
    error,
    refresh,
    createSession,
    selectSession,
    deleteSession,
    finalizeDeletedSession,
    restoreSession,
    renameSession,
    startDraft,
    updateSession,
    setMessages,
  } = useRepositoryChatSessions({
    repository,
    language,
    scope: chatScope,
    initialDraft: startInDraft,
  });
  const {
    canChat,
    unavailableReason,
    unavailableKind,
    isSending,
    error: chatError,
    errorKind: chatErrorKind,
    toolEvents,
    evidenceById,
    feedbackById,
    loadEvidence,
    send,
    stop,
    retry,
    regenerate,
    editAndResend,
    submitFeedback,
  } = useRepositoryChat({
    repository,
    session: activeSession,
    messages,
    onMessagesChange: setMessages,
    onSessionChange: updateSession,
    scope: chatScope,
  });

  const fullscreen = repositoryChatSettings.layout === 'fullscreen';
  const lastMessage = messages[messages.length - 1];
  const statusAnnouncement = useTurnStatusAnnouncement(
    lastMessage?.role === 'assistant' ? lastMessage.status : '',
    language,
  );

  useEffect(() => {
    if (!isOpen) {
      setShowHistory(false);
      setEditingMessageId(null);
      previousActiveSessionIdRef.current = null;
      return;
    }
    setShowHistory(window.matchMedia?.('(min-width: 900px)').matches ?? false);
  }, [isOpen, repository.id]);

  // A newly sent user turn becomes the visual anchor; later stream chunks only
  // follow the bottom while the user remains there.
  useEffect(() => {
    const element = messageRegionRef.current;
    if (!element) return;
    if (shouldAnchorToUserRef.current) {
      shouldAnchorToUserRef.current = false;
      requestAnimationFrame(() => {
        const nodes = element.querySelectorAll<HTMLElement>('[data-message-role="user"]');
        const node = nodes[nodes.length - 1];
        if (node) element.scrollTo({ top: Math.max(0, node.offsetTop - 20), behavior: 'smooth' });
      });
      return;
    }
    if (isPinnedToBottom) element.scrollTo({ top: element.scrollHeight });
  }, [messages, toolEvents, isPinnedToBottom]);

  const handleRegionScroll = useCallback(() => {
    const element = messageRegionRef.current;
    if (!element) return;
    setIsPinnedToBottom(element.scrollHeight - element.scrollTop - element.clientHeight < 80);
  }, []);

  const scrollToBottom = useCallback(() => {
    const element = messageRegionRef.current;
    if (!element) return;
    setIsPinnedToBottom(true);
    element.scrollTo({ top: element.scrollHeight, behavior: 'smooth' });
  }, []);

  const initialSessionAppliedRef = useRef<string | null>(null);
  useEffect(() => {
    initialSessionAppliedRef.current = null;
  }, [repository.id]);
  useEffect(() => {
    if (!isOpen) initialSessionAppliedRef.current = null;
  }, [isOpen]);
  useEffect(() => {
    const nextSessionId = activeSession?.id ?? null;
    const previousSessionId = previousActiveSessionIdRef.current;
    previousActiveSessionIdRef.current = nextSessionId;
    if (!previousSessionId || previousSessionId === nextSessionId) return;
    setEditingMessageId(null);
    if (nextSessionId) setDraft('');
  }, [activeSession?.id]);
  useEffect(() => {
    if (
      !isOpen ||
      !initialSessionId ||
      initialSessionAppliedRef.current === initialSessionId ||
      isLoading
    )
      return;
    if (initialSessionId === GLOBAL_CHAT_NEW_SESSION_SENTINEL) {
      initialSessionAppliedRef.current = initialSessionId;
      startDraft();
      return;
    }
    if (!sessions.some((session) => session.id === initialSessionId)) return;
    if (activeSession?.id === initialSessionId && !error) {
      initialSessionAppliedRef.current = initialSessionId;
      return;
    }
    if (error) return;
    void selectSession(initialSessionId).then((selected) => {
      if (selected) initialSessionAppliedRef.current = initialSessionId;
    });
  }, [
    activeSession?.id,
    error,
    initialSessionId,
    isOpen,
    isLoading,
    selectSession,
    sessions,
    startDraft,
  ]);

  const submit = useCallback(
    async (question: string) => {
      const normalized = question.trim();
      if (!normalized || !canChat || isSending) return;
      setIsPinnedToBottom(true);
      if (editingMessageId) {
        shouldAnchorToUserRef.current = true;
        if (await editAndResend(editingMessageId, normalized)) {
          setEditingMessageId(null);
          setDraft('');
        }
        return;
      }
      if (!activeSession) {
        const created = await createSession();
        if (!created) {
          shouldAnchorToUserRef.current = false;
          return;
        }
        shouldAnchorToUserRef.current = true;
        setDraft('');
        await send(normalized, [], false, created);
        return;
      }
      shouldAnchorToUserRef.current = true;
      setDraft('');
      await send(normalized);
    },
    [activeSession, canChat, createSession, editAndResend, editingMessageId, isSending, send],
  );

  const startNewConversation = useCallback(() => {
    if (isSending || isLoading) return;
    setDraft('');
    setEditingMessageId(null);
    startDraft();
    setShowHistory(false);
  }, [isLoading, isSending, startDraft]);

  const handleDelete = useCallback(
    async (sessionId = activeSession?.id) => {
      if (!sessionId || isSending) return;
      const deleted = sessions.find((session) => session.id === sessionId) ?? null;
      const succeeded = await deleteSession(sessionId);
      if (!succeeded) return;
      if (deleted) {
        toastUndo(
          t('repositoryChatSheet.conversation-deleted'),
          () => {
            void restoreSession(deleted);
          },
          {
            undoLabel: t('repositoryChatSheet.undo'),
            onDismiss: () => {
              void finalizeDeletedSession(sessionId);
            },
          },
        );
      } else {
        void finalizeDeletedSession(sessionId);
      }
    },
    [
      activeSession?.id,
      deleteSession,
      finalizeDeletedSession,
      isSending,
      restoreSession,
      sessions,
      t,
      toastUndo,
    ],
  );

  const navigateToSettingsTab = useCallback(
    (tab: 'ai' | 'general') => {
      try {
        sessionStorage.setItem(PENDING_SETTINGS_TAB_KEY, tab);
      } catch {
        // Ignore storage restrictions and still attempt view + event navigation.
      }
      setSettingsReturnView?.('repositories');
      setCurrentView('settings');
      window.dispatchEvent(new CustomEvent(NAVIGATE_SETTINGS_TAB_EVENT, { detail: { tab } }));
    },
    [setCurrentView, setSettingsReturnView],
  );

  const navigateToAiSettings = () => navigateToSettingsTab('ai');
  const navigateToGeneralSettings = () => navigateToSettingsTab('general');

  const handleCopyAnswer = async (message: RepositoryChatMessage) => {
    const loadedEvidence = await loadEvidence(message.evidenceIds).catch(() => null);
    const evidences = loadedEvidence
      ? message.evidenceIds.map((id) => loadedEvidence[id]).filter(Boolean)
      : [];
    const content =
      message.role === 'user'
        ? message.content
        : loadedEvidence
          ? formatAnswerForCopy(message.content, evidences, t('repositoryChatSheet.sources'))
          : stripCitationsForCopy(message.content);
    const result = await safeWriteText(content);
    toast(
      result.success
        ? t('repositoryChatSheet.answer-copied')
        : result.error || t('repositoryChatSheet.copy-failed'),
      result.success ? 'success' : 'error',
    );
  };

  const handleEdit = (message: RepositoryChatMessage) => {
    if (isSending) return;
    setDraft(message.content);
    setEditingMessageId(message.id);
  };

  const editLast = () => {
    const lastUser = [...messages].reverse().find((message) => message.role === 'user');
    if (lastUser) handleEdit(lastUser);
  };

  const handleScopeChange = useCallback(
    (nextScope: RepositoryChatScope) => {
      if (isSending || isLoading || nextScope === chatScope) return;
      setDraft('');
      setEditingMessageId(null);
      setChatScope(nextScope);
    },
    [chatScope, isLoading, isSending],
  );

  const handleToggleExcludePersonalNotes = useCallback(() => {
    const next = !excludePersonalNotes;
    setExcludePersonalNotesFromRemoteAI(next);
    setExcludePersonalNotes(next);
  }, [excludePersonalNotes]);

  const exportCurrent = async () => {
    if (!activeSession) return;
    try {
      const evidenceIds = Array.from(new Set(messages.flatMap((message) => message.evidenceIds)));
      const exportEvidence = await loadEvidence(evidenceIds);
      const exportTitle = isGlobalScope ? t('globalChat.title') : repository.full_name;
      const filePrefix = isGlobalScope
        ? 'global-starred-library'
        : repository.full_name.replace('/', '-');
      downloadMarkdown(
        `${filePrefix}-${activeSession.id}.md`,
        markdownForSession(
          exportTitle,
          activeSession,
          messages,
          exportEvidence,
          t('repositoryChatSheet.sources'),
        ),
      );
    } catch {
      toast(t('repositoryChatSheet.export-failed'), 'error');
    }
  };

  useEffect(() => {
    if (!effectiveOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const command = event.metaKey || event.ctrlKey;
      if (command && event.shiftKey && event.key.toLowerCase() === 'o') {
        event.preventDefault();
        startNewConversation();
      } else if (command && event.key.toLowerCase() === 'b') {
        event.preventDefault();
        setShowHistory((previous) => !previous);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [effectiveOpen, startNewConversation]);

  useEffect(() => {
    if (!effectiveOpen || !isSending) return;
    const onEscapeCapture = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      stop();
    };
    document.addEventListener('keydown', onEscapeCapture, true);
    return () => document.removeEventListener('keydown', onEscapeCapture, true);
  }, [effectiveOpen, isSending, stop]);

  const isCopyable = useMemo(
    () =>
      (message: RepositoryChatMessage): boolean =>
        message.role === 'assistant' &&
        message.status !== 'streaming' &&
        message.status !== 'error' &&
        message.content.trim().length > 0 &&
        message.content.trim() !== t('repositoryChatService.no-verified-summary') &&
        !(
          message.status === 'aborted' &&
          message.content.trim() === t('useRepositoryChat.generation-stopped')
        ),
    [t],
  );

  return (
    <Sheet
      open={effectiveOpen}
      onOpenChange={(open) => {
        if (!open && isRepositoriesViewActive) onClose();
      }}
    >
      <SheetContent
        side="right"
        className={`gap-0 p-0 ${fullscreen ? 'inset-0 left-0 right-0 w-screen max-w-none sm:max-w-none' : 'w-[min(100vw-1rem,56rem)] sm:max-w-none'}`}
        closeLabel={t('repositoryChatSheet.close-repository-chat')}
        // 内置关闭按钮与 h-11 头部行同高对齐：(44 - 28) / 2 = 8px = top-2，保证与新建会话/展开/更多按钮同一中线。
        closeClassName="top-2"
        onPointerDownOutside={(event) => {
          event.preventDefault();
          window.setTimeout(onClose, 0);
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onCloseAutoFocus?.();
        }}
        onEscapeKeyDown={(event) => {
          if (isSending) {
            event.preventDefault();
            stop();
          }
        }}
      >
        <SheetTitle className="sr-only">
          {isGlobalScope ? t('globalChat.title') : repository.full_name}
        </SheetTitle>
        <SheetDescription className="sr-only">
          {isGlobalScope
            ? t('globalChat.empty-description')
            : t('repositoryChatSheet.ask-this-repository')}
        </SheetDescription>
        <div className="shrink-0 border-b border-subtle px-3 pr-12 [&_header]:border-b-0">
          <ChatHeader
            repository={repository}
            session={activeSession}
            chatScope={chatScope}
            canToggleScope={!isGlobalOnlyRepo}
            onScopeChange={handleScopeChange}
            excludePersonalNotes={excludePersonalNotes}
            onToggleExcludePersonalNotes={handleToggleExcludePersonalNotes}
            fullscreen={fullscreen}
            historyOpen={showHistory}
            isSending={isSending}
            isLoading={isLoading}
            onBack={onBack}
            onNew={startNewConversation}
            onToggleHistory={() => setShowHistory((previous) => !previous)}
            onToggleFullscreen={() =>
              setRepositoryChatSettings({ layout: fullscreen ? 'sheet' : 'fullscreen' })
            }
            onOpenGithub={() => window.open(repository.html_url, '_blank', 'noopener,noreferrer')}
            onExport={() => void exportCurrent()}
            onSettings={navigateToAiSettings}
            onDelete={() => void handleDelete()}
          />
        </div>

        <div className="relative flex min-h-0 flex-1 flex-row overflow-hidden">
          {showHistory ? (
            <>
              <button
                type="button"
                className="absolute inset-0 z-10 bg-scrim focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:hidden"
                onClick={() => setShowHistory(false)}
                aria-label={t('repositoryChatSheet.close-history')}
                title={t('repositoryChatSheet.close-history')}
              />
              <aside
                aria-label={t('repositoryChatSheet.history-sidebar-label')}
                className="absolute inset-y-0 left-0 z-20 h-full w-64 shrink-0 border-r border-subtle bg-navigator p-3 shadow-elev-2 md:static md:z-auto md:shadow-none"
              >
                <RepositoryChatHistoryPanel
                  sessions={sessions}
                  activeSessionId={activeSession?.id}
                  language={language}
                  disabled={isLoading || isSending}
                  onSelect={(sessionId) => {
                    void selectSession(sessionId);
                    if (!window.matchMedia?.('(min-width: 768px)').matches) setShowHistory(false);
                  }}
                  onDelete={(sessionId) => void handleDelete(sessionId)}
                  onRename={(sessionId, title) => void renameSession(sessionId, title)}
                />
              </aside>
            </>
          ) : null}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className="relative min-h-0 flex-1">
              <div
                ref={messageRegionRef}
                onScroll={handleRegionScroll}
                className="h-full overflow-y-auto scroll-pb-36 px-4 sm:px-6"
              >
                {error ? (
                  <InlineErrorState
                    variant="panel"
                    message={error}
                    retryLabel={t('repositoryChatSheet.retry')}
                    onRetry={() => {
                      if (activeSession) void selectSession(activeSession.id);
                      else void refresh();
                    }}
                  />
                ) : isLoading ? (
                  <div
                    className="mx-auto flex w-full max-w-3xl flex-col gap-3 pt-8"
                    role="status"
                    aria-label={t('repositoryChatSheet.restoring-conversation')}
                  >
                    <Skeleton className="ml-auto h-11 w-2/3 rounded-lg" />
                    <Skeleton className="h-24 w-full rounded-lg" />
                    <Skeleton className="h-16 w-4/5 rounded-lg" />
                  </div>
                ) : !canChat ? (
                  <div className="mx-auto mt-20 flex max-w-md flex-col items-center gap-3 rounded-lg bg-sunken px-6 py-8 text-center">
                    <MessageSquareText
                      className="size-10 stroke-[1.5] text-tertiary"
                      aria-hidden="true"
                    />
                    <div className="space-y-1">
                      <p className="text-label-lg font-medium text-foreground">
                        {t('repositoryChatSheet.repository-chat-is-not-ready')}
                      </p>
                      <p className="text-label-sm text-secondary">{unavailableReason}</p>
                    </div>
                    <Button
                      type="button"
                      variant="primary"
                      size="md"
                      onClick={
                        unavailableKind === 'missing-github-token'
                          ? navigateToGeneralSettings
                          : navigateToAiSettings
                      }
                    >
                      <Settings2 className="mr-1.5 size-3.5" aria-hidden="true" />
                      {unavailableKind === 'missing-github-token'
                        ? t('repositoryChatSheet.configure-github-token')
                        : t('repositoryChatSheet.configure-ai-service')}
                    </Button>
                  </div>
                ) : messages.length === 0 ? (
                  <EmptyState
                    repository={repository}
                    isGlobalScope={isGlobalScope}
                    onAsk={(question) => void submit(question)}
                  />
                ) : (
                  <MessageList
                    repository={repository}
                    messages={messages}
                    toolEvents={toolEvents}
                    evidenceById={evidenceById}
                    feedbackById={feedbackById}
                    language={language}
                    isSending={isSending}
                    canRegenerate={Boolean(
                      lastMessage &&
                      lastMessage.role === 'assistant' &&
                      lastMessage === messages[messages.length - 1],
                    )}
                    errorMessage={chatError}
                    errorKind={chatErrorKind ?? null}
                    onUpdateGitHubToken={navigateToGeneralSettings}
                    isAnswerCopyable={isCopyable}
                    onCopy={(message) => {
                      void handleCopyAnswer(message);
                    }}
                    onEdit={handleEdit}
                    onRegenerate={() => void regenerate()}
                    onRetry={() => void retry()}
                    onFeedback={(messageId, rating) => void submitFeedback(messageId, rating)}
                  />
                )}
              </div>
              {!isPinnedToBottom && (
                <IconTooltipButton
                  label={t('repositoryChatSheet.scroll-to-latest')}
                  variant="outline"
                  className="absolute bottom-4 right-4 size-control rounded-full bg-floating shadow-elev-2 text-secondary hover:text-foreground"
                  onClick={scrollToBottom}
                >
                  <span aria-hidden="true">↓</span>
                </IconTooltipButton>
              )}
            </div>

            <div className="shrink-0 px-4 sm:px-6">
              <p role="status" className="sr-only">
                {statusAnnouncement}
              </p>
              <Composer
                value={draft}
                onChange={setDraft}
                onSend={() => void submit(draft)}
                onStop={stop}
                onEditLast={editLast}
                onCancelEdit={() => {
                  setEditingMessageId(null);
                  setDraft('');
                }}
                editing={Boolean(editingMessageId)}
                isSending={isSending}
                canChat={canChat && !isLoading && !error}
                taskDepth={repositoryChatSettings.taskDepth}
                onDepthChange={(taskDepth) => setRepositoryChatSettings({ taskDepth })}
                language={language}
                sourceSha={activeSession?.sourceRefSha}
                isGlobalScope={isGlobalScope}
              />
            </div>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
};

export default RepositoryChatSheet;

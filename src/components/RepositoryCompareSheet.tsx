import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Copy,
  Check,
  ExternalLink,
  PenLine,
  RefreshCw,
  Send,
  Sparkles,
  Square,
  Star,
  GitFork,
  Scale,
  Calendar,
  CircleAlert,
  Archive,
  Trash2,
  RotateCcw,
} from 'lucide-react';
import type { Repository } from '../types';
import { useT } from '../i18n/useT';
import { formatDate } from '../i18n/format';
import { useAppStore } from '../store/useAppStore';
import { useAIConfigStatus } from '../hooks/useAIConfigStatus';
import { useRepositoryCompare } from '../features/repositories/hooks/useRepositoryCompare';
import type { RepositoryCompareColumn } from '../features/repositories/application/repositoryCompare';
import { formatNumber, getLanguageColor } from '../utils/repositoryDisplay';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from './ui/sheet';
import { Button } from './ui/button';
import { Avatar } from './ui/avatar';
import { Input } from './ui/input';
import { ScrollableRegion } from './ui/scrollable-region';
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './ui/table';
import MarkdownRenderer from './MarkdownRenderer';
import { AISetupPopover } from './AISetupPopover';
import { RepositoryEditModal } from './RepositoryEditModal';

interface RepositoryCompareSheetProps {
  isOpen: boolean;
  repositories: Repository[];
  onClose: () => void;
}

export const RepositoryCompareSheet: React.FC<RepositoryCompareSheetProps> = ({
  isOpen,
  repositories,
  onClose,
}) => {
  const t = useT('repositories');
  const language = useAppStore((state) => state.language);
  const storeRepositories = useAppStore((state) => state.repositories);
  const aiConfigStatus = useAIConfigStatus();

  // Keep compared repositories reactive to store edits (e.g. inline notes edits)
  const liveRepositories = useMemo(() => {
    const byId = new Map(storeRepositories.map((r) => [r.id, r]));
    return repositories.map((repo) => byId.get(repo.id) ?? repo);
  }, [repositories, storeRepositories]);

  const {
    columns,
    turns,
    streamingText,
    isGenerating,
    error,
    generateSummary,
    askFollowUp,
    stopGeneration,
    retryTurn,
    restoreFailedTurn,
    resetConversation,
    copyMarkdownReport,
  } = useRepositoryCompare(liveRepositories, isOpen);

  const [question, setQuestion] = useState('');
  const [copied, setCopied] = useState(false);
  const [confirmingRegenerate, setConfirmingRegenerate] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [editingNotesRepo, setEditingNotesRepo] = useState<Repository | null>(null);

  useEffect(() => {
    if (!isOpen || isGenerating || turns.length === 0) {
      setConfirmingRegenerate(false);
    }
  }, [isGenerating, isOpen, turns.length]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopyMarkdown = async () => {
    const ok = await copyMarkdownReport();
    if (!ok) return;
    setCopied(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopied(false);
      copyTimerRef.current = null;
    }, 1800);
  };

  const handleSubmitQuestion = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = question.trim();
    if (!trimmed || isGenerating) return;
    setQuestion('');
    void askFollowUp(trimmed);
  };

  const renderHealthFacts = (col: RepositoryCompareColumn) => {
    const facts: Array<{ key: string; label: string; tone: 'neutral' | 'warning' | 'danger' }> = [];
    if (col.healthFacts.archive === 'archived') {
      facts.push({
        key: 'archived',
        label: t('repositoryCompare.health-archived'),
        tone: 'danger',
      });
    }
    if (col.healthFacts.activity === 'active') {
      facts.push({
        key: 'active',
        label: t('compareSheet.health-active'),
        tone: 'neutral',
      });
    } else if (col.healthFacts.activity === 'inactive') {
      facts.push({
        key: 'inactive',
        label:
          col.healthSnapshot.daysSinceLastPush !== null
            ? t('repositoryCompare.health-inactive-days', {
                days: col.healthSnapshot.daysSinceLastPush,
              })
            : t('compareSheet.health-inactive'),
        tone: 'warning',
      });
    }
    if (col.healthFacts.license === 'declared') {
      facts.push({
        key: 'license',
        label: t('compareSheet.health-has-license'),
        tone: 'neutral',
      });
    } else {
      facts.push({
        key: 'no-license',
        label: t('compareSheet.health-no-license'),
        tone: 'warning',
      });
    }

    if (facts.length === 0) {
      return <span className="text-label-sm text-tertiary">—</span>;
    }

    return (
      <div className="flex flex-wrap gap-1">
        {facts.map((fact) => (
          <span
            key={fact.key}
            className={`inline-flex items-center gap-1 rounded-xs px-1.5 py-0.5 text-caption font-medium ${
              fact.tone === 'danger'
                ? 'bg-destructive-tint text-destructive'
                : fact.tone === 'warning'
                  ? 'bg-warning-tint text-warning'
                  : 'bg-fill-hover text-secondary'
            }`}
          >
            {fact.key === 'archived' && <Archive className="size-3" aria-hidden="true" />}
            <span>{fact.label}</span>
          </span>
        ))}
      </div>
    );
  };

  const hasConversation = turns.length > 0 || Boolean(streamingText);
  const hasFollowUps = turns.some((turn) => turn.role === 'user' || turn.kind === 'followup');

  const handleRequestRegenerate = () => {
    if (hasFollowUps) {
      setConfirmingRegenerate(true);
      return;
    }
    void generateSummary();
  };

  return (
    <>
      <Sheet open={isOpen} onOpenChange={(open) => !open && onClose()}>
        <SheetContent
          side="right"
          className="flex h-full w-full flex-col gap-0 p-0 sm:max-w-[min(92vw,1180px)]"
        >
          {/* Header */}
          <SheetHeader className="flex flex-row items-center justify-between gap-3 border-b border-subtle px-5 py-3.5 pr-12">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <SheetTitle className="truncate text-title font-semibold text-foreground">
                  {t('repositoryCompare.title')}
                </SheetTitle>
                <span className="inline-flex h-5 items-center rounded-full bg-accent-tint px-2 text-caption font-medium text-accent-text tabular-nums">
                  {t('repositoryCompare.repo-count', { count: columns.length })}
                </span>
              </div>
              <SheetDescription className="mt-0.5 text-label-sm text-secondary">
                {t('repositoryCompare.subtitle')}
              </SheetDescription>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void handleCopyMarkdown()}
                className="h-control-sm gap-1.5 rounded-md px-2.5 text-label-sm"
              >
                {copied ? (
                  <Check className="size-3.5 text-status-green" aria-hidden="true" />
                ) : (
                  <Copy className="size-3.5" aria-hidden="true" />
                )}
                <span>{t('repositoryCompare.copy-markdown')}</span>
              </Button>
            </div>
          </SheetHeader>

          {/* Body: Upper Side-by-Side Table + Lower AI Selection Summary & Q&A */}
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto scrollbar-auto">
            {/* Upper Section: Side-by-Side Comparison Matrix */}
            <div className="border-b border-subtle bg-paper/40 p-5">
              <Table
                regionLabel={t('app:repositoryCompare.table-region')}
                containerClassName="overflow-x-auto rounded-lg border border-subtle bg-raised shadow-elev-0"
                className="w-full min-w-[680px] border-collapse text-left"
              >
                <TableCaption srOnly>{t('app:repositoryCompare.table-caption')}</TableCaption>
                <TableHeader>
                  <TableRow className="border-b border-subtle bg-sunken/70 hover:bg-sunken/70">
                    <TableHead
                      scope="col"
                      className="sticky left-0 z-10 h-auto w-36 bg-sunken/95 px-3.5 py-3 text-label-sm font-medium text-secondary"
                    >
                      {t('repositoryCompare.dimension')}
                    </TableHead>
                    {columns.map((col) => (
                      <TableHead
                        key={col.repo.id}
                        scope="col"
                        className="h-auto min-w-[200px] border-l border-subtle px-3.5 py-3 align-top font-normal text-foreground"
                      >
                        <div className="flex items-start gap-2.5">
                          <Avatar
                            src={col.repo.owner.avatar_url}
                            alt={col.repo.owner.login}
                            fallbackName={col.repo.owner.login}
                            className="mt-0.5 size-7 shrink-0 rounded-sm shadow-elev-0"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <a
                                href={col.repo.html_url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex min-w-0 items-center gap-1 text-label font-semibold text-foreground hover:text-accent-text"
                              >
                                <span className="truncate">{col.repo.name}</span>
                                <ExternalLink className="size-3 shrink-0 text-tertiary" />
                              </a>
                            </div>
                            <p className="truncate font-mono text-caption text-tertiary">
                              {col.repo.owner.login}
                            </p>
                            {col.alias && (
                              <span className="mt-1 inline-flex max-w-full items-center truncate rounded-xs bg-accent-tint/80 px-1.5 py-0.5 text-caption font-medium text-accent-text">
                                {col.alias}
                              </span>
                            )}
                          </div>
                        </div>
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody className="divide-y divide-subtle text-label-sm">
                  {/* Language */}
                  <TableRow className="border-0 hover:bg-transparent">
                    <TableHead
                      scope="row"
                      className="sticky left-0 z-10 h-auto bg-raised px-3.5 py-2.5 text-label-sm font-medium text-secondary"
                    >
                      {t('repositoryCompare.row-language')}
                    </TableHead>
                    {columns.map((col) => (
                      <TableCell
                        key={col.repo.id}
                        className="border-l border-subtle px-3.5 py-2.5 text-foreground"
                      >
                        {col.language ? (
                          <span className="inline-flex items-center gap-1.5">
                            <span
                              className="size-2 shrink-0 rounded-full"
                              style={{ backgroundColor: getLanguageColor(col.language) }}
                            />
                            <span>{col.language}</span>
                          </span>
                        ) : (
                          <span className="text-tertiary">—</span>
                        )}
                      </TableCell>
                    ))}
                  </TableRow>

                  {/* Stars & Forks */}
                  <TableRow className="border-0 hover:bg-transparent">
                    <TableHead
                      scope="row"
                      className="sticky left-0 z-10 h-auto bg-raised px-3.5 py-2.5 text-label-sm font-medium text-secondary"
                    >
                      {t('repositoryCompare.row-stars-forks')}
                    </TableHead>
                    {columns.map((col) => (
                      <TableCell
                        key={col.repo.id}
                        className="border-l border-subtle px-3.5 py-2.5 tabular-nums text-foreground"
                      >
                        <div className="flex items-center gap-3">
                          <span className="inline-flex items-center gap-1">
                            <Star className="size-3.5 text-tertiary" aria-hidden="true" />
                            {formatNumber(col.stars)}
                          </span>
                          <span className="inline-flex items-center gap-1 text-secondary">
                            <GitFork className="size-3.5 text-tertiary" aria-hidden="true" />
                            {formatNumber(col.forks)}
                          </span>
                        </div>
                      </TableCell>
                    ))}
                  </TableRow>

                  {/* Last Pushed */}
                  <TableRow className="border-0 hover:bg-transparent">
                    <TableHead
                      scope="row"
                      className="sticky left-0 z-10 h-auto bg-raised px-3.5 py-2.5 text-label-sm font-medium text-secondary"
                    >
                      {t('repositoryCompare.row-last-pushed')}
                    </TableHead>
                    {columns.map((col) => (
                      <TableCell
                        key={col.repo.id}
                        className="border-l border-subtle px-3.5 py-2.5 tabular-nums text-secondary"
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <Calendar className="size-3.5 text-tertiary" aria-hidden="true" />
                          <span>
                            {col.pushedAt ? formatDate(new Date(col.pushedAt), language) : '—'}
                          </span>
                        </span>
                      </TableCell>
                    ))}
                  </TableRow>

                  {/* License */}
                  <TableRow className="border-0 hover:bg-transparent">
                    <TableHead
                      scope="row"
                      className="sticky left-0 z-10 h-auto bg-raised px-3.5 py-2.5 text-label-sm font-medium text-secondary"
                    >
                      {t('repositoryCompare.row-license')}
                    </TableHead>
                    {columns.map((col) => (
                      <TableCell
                        key={col.repo.id}
                        className="border-l border-subtle px-3.5 py-2.5 text-secondary"
                      >
                        {col.license ? (
                          <span className="inline-flex items-center gap-1.5">
                            <Scale className="size-3.5 text-tertiary" aria-hidden="true" />
                            <span>{col.license}</span>
                          </span>
                        ) : (
                          <span className="text-tertiary">—</span>
                        )}
                      </TableCell>
                    ))}
                  </TableRow>

                  {/* Objective Health Facts */}
                  <TableRow className="border-0 hover:bg-transparent">
                    <TableHead
                      scope="row"
                      className="sticky left-0 z-10 h-auto bg-raised px-3.5 py-2.5 align-top text-label-sm font-medium text-secondary"
                    >
                      {t('repositoryCompare.row-health-facts')}
                    </TableHead>
                    {columns.map((col) => (
                      <TableCell
                        key={col.repo.id}
                        className="border-l border-subtle px-3.5 py-2.5 align-top"
                      >
                        {renderHealthFacts(col)}
                      </TableCell>
                    ))}
                  </TableRow>

                  {/* AI Summary / Description */}
                  <TableRow className="border-0 hover:bg-transparent">
                    <TableHead
                      scope="row"
                      className="sticky left-0 z-10 h-auto bg-raised px-3.5 py-2.5 align-top text-label-sm font-medium text-secondary"
                    >
                      {t('repositoryCompare.row-summary')}
                    </TableHead>
                    {columns.map((col) => (
                      <TableCell
                        key={col.repo.id}
                        className="border-l border-subtle px-3.5 py-2.5 align-top text-secondary"
                      >
                        <p className="leading-relaxed whitespace-pre-wrap wrap-break-word">
                          {col.aiSummary || col.description || t('repositoryCompare.no-summary')}
                        </p>
                      </TableCell>
                    ))}
                  </TableRow>

                  {/* Personal Notes */}
                  <TableRow className="border-0 hover:bg-transparent">
                    <TableHead
                      scope="row"
                      className="sticky left-0 z-10 h-auto bg-raised px-3.5 py-2.5 align-top text-label-sm font-medium text-secondary"
                    >
                      {t('repositoryCompare.row-personal-notes')}
                    </TableHead>
                    {columns.map((col) => (
                      <TableCell
                        key={col.repo.id}
                        className="border-l border-subtle px-3.5 py-2.5 align-top"
                      >
                        <div className="space-y-2">
                          {col.notes ? (
                            <ScrollableRegion
                              aria-label={t('app:repositoryCompare.personal-notes-region', {
                                name: col.repo.name,
                              })}
                              className="max-h-40 overflow-y-auto scrollbar-auto rounded-md bg-sunken/60 p-2"
                            >
                              <MarkdownRenderer content={col.notes} fontSize="small" breaks />
                            </ScrollableRegion>
                          ) : (
                            <p className="text-caption text-tertiary">
                              {t('repositoryCompare.no-personal-notes')}
                            </p>
                          )}
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => setEditingNotesRepo(col.repo)}
                            className="h-6 gap-1 rounded-sm px-2 text-caption text-accent-text hover:bg-accent-tint/70"
                          >
                            <PenLine className="size-3" aria-hidden="true" />
                            <span>{t('repositoryCompare.edit-notes')}</span>
                          </Button>
                        </div>
                      </TableCell>
                    ))}
                  </TableRow>
                </TableBody>
              </Table>
            </div>

            {/* Lower Section: AI Selection Advice & Streaming Follow-up Q&A */}
            <div className="flex flex-1 flex-col gap-3 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sparkles className="size-4 text-accent-text" aria-hidden="true" />
                  <h3 className="text-label-lg font-semibold text-foreground">
                    {t('repositoryCompare.ai-section-title')}
                  </h3>
                </div>
                <div className="flex items-center gap-2">
                  {hasConversation && !isGenerating && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={resetConversation}
                      className="h-control-sm gap-1 rounded-md px-2 text-label-sm text-secondary hover:text-foreground"
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                      <span>{t('repositoryCompare.clear-ai-conversation')}</span>
                    </Button>
                  )}
                  {isGenerating ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={stopGeneration}
                      className="h-control-sm gap-1.5 rounded-md px-2.5 text-label-sm text-destructive"
                    >
                      <Square className="size-3 fill-current" aria-hidden="true" />
                      <span>{t('repositoryCompare.stop-generating')}</span>
                    </Button>
                  ) : aiConfigStatus.isConfigured ? (
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      disabled={columns.length < 2}
                      onClick={handleRequestRegenerate}
                      className="h-control-sm gap-1.5 rounded-md px-3 text-label-sm"
                    >
                      <RefreshCw className="size-3.5" aria-hidden="true" />
                      <span>
                        {hasConversation
                          ? t('repositoryCompare.regenerate-ai-summary')
                          : t('repositoryCompare.generate-ai-summary')}
                      </span>
                    </Button>
                  ) : (
                    <AISetupPopover reason={aiConfigStatus.reason}>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-control-sm gap-1.5 rounded-md px-3 text-label-sm"
                      >
                        <Sparkles className="size-3.5" aria-hidden="true" />
                        <span>{t('repositoryCompare.generate-ai-summary')}</span>
                      </Button>
                    </AISetupPopover>
                  )}
                </div>
              </div>

              {confirmingRegenerate && !isGenerating && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/30 bg-warning-tint px-3.5 py-2 text-label-sm text-foreground"
                >
                  <span>{t('chat:compareChat.regenerate-confirm-message')}</span>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setConfirmingRegenerate(false)}
                      className="h-7 px-2.5 text-label-sm"
                    >
                      {t('chat:globalChatHistorySheet.cancel')}
                    </Button>
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      onClick={() => {
                        setConfirmingRegenerate(false);
                        void generateSummary();
                      }}
                      className="h-7 px-2.5 text-label-sm"
                    >
                      {t('chat:compareChat.confirm-regenerate')}
                    </Button>
                  </div>
                </div>
              )}

              {error && (
                <div className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive-tint px-3.5 py-2.5 text-label-sm text-destructive">
                  <CircleAlert className="size-4 shrink-0" aria-hidden="true" />
                  <span>{error}</span>
                </div>
              )}

              {/* AI Summary & Messages Container */}
              <div className="space-y-3 rounded-lg border border-subtle bg-raised p-4 shadow-elev-0">
                {!hasConversation && !isGenerating ? (
                  <p className="text-label-sm text-secondary">
                    {t('repositoryCompare.ai-empty-prompt')}
                  </p>
                ) : (
                  <>
                    {turns.map((turn, index) => {
                      if (turn.role === 'user') {
                        return (
                          <div
                            key={turn.id}
                            className="ml-auto max-w-[85%] rounded-lg bg-accent-tint px-3.5 py-2.5 text-label-sm text-foreground"
                          >
                            <p className="whitespace-pre-wrap">{turn.content}</p>
                          </div>
                        );
                      }

                      const hasPrecedingUser = index > 0 && turns[index - 1]?.role === 'user';

                      if (turn.status === 'error') {
                        return (
                          <div
                            key={turn.id}
                            role="alert"
                            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive-tint px-3.5 py-2.5 text-label-sm text-destructive"
                          >
                            <div className="flex min-w-0 flex-1 items-start gap-2">
                              <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                              <span className="min-w-0 flex-1 wrap-break-word">
                                {turn.errorMessage || t('compareSheet.ai-failed')}
                              </span>
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              {hasPrecedingUser && (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  disabled={isGenerating}
                                  onClick={() => {
                                    const restored = restoreFailedTurn(turn.id);
                                    if (restored !== null) {
                                      setQuestion(restored);
                                      requestAnimationFrame(() => inputRef.current?.focus());
                                    }
                                  }}
                                  className="h-7 gap-1 px-2 text-label-sm text-foreground"
                                >
                                  <RotateCcw className="size-3" aria-hidden="true" />
                                  <span>{t('chat:compareChat.restore-to-input')}</span>
                                </Button>
                              )}
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={isGenerating}
                                onClick={() => void retryTurn(turn.id)}
                                className="h-7 gap-1 px-2.5 text-label-sm text-foreground"
                              >
                                <RefreshCw className="size-3" aria-hidden="true" />
                                <span>{t('chat:repositoryChatSheet.retry')}</span>
                              </Button>
                            </div>
                          </div>
                        );
                      }

                      if (turn.status === 'stopped') {
                        return (
                          <div
                            key={turn.id}
                            className="space-y-2 rounded-md border border-subtle bg-paper p-3.5"
                          >
                            {turn.content ? (
                              <MarkdownRenderer content={turn.content} fontSize="small" breaks />
                            ) : (
                              <p className="text-label-sm text-tertiary">
                                {t('chat:useRepositoryChat.generation-stopped')}
                              </p>
                            )}
                            <div className="flex items-center justify-between gap-2 border-t border-subtle pt-2">
                              <span className="inline-flex items-center rounded-full border border-subtle bg-sunken px-2 py-0.5 text-caption font-medium text-tertiary">
                                {t('chat:repositoryChatSheet.stopped')}
                              </span>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled={isGenerating}
                                onClick={() => void retryTurn(turn.id)}
                                className="h-7 gap-1 px-2 text-label-sm text-secondary hover:text-foreground"
                              >
                                <RefreshCw className="size-3" aria-hidden="true" />
                                <span>{t('chat:repositoryChatSheet.regenerate')}</span>
                              </Button>
                            </div>
                          </div>
                        );
                      }

                      return (
                        <div
                          key={turn.id}
                          className="rounded-md border border-subtle bg-paper p-3.5"
                        >
                          <MarkdownRenderer content={turn.content} fontSize="small" breaks />
                        </div>
                      );
                    })}
                    {isGenerating && (
                      <div className="rounded-md border border-subtle bg-paper p-3.5">
                        <MarkdownRenderer content={streamingText || '…'} fontSize="small" breaks />
                      </div>
                    )}
                  </>
                )}
              </div>

              {/* Follow-up Input */}
              <form onSubmit={handleSubmitQuestion} className="flex items-center gap-2 pt-1">
                <Input
                  ref={inputRef}
                  type="text"
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  disabled={!aiConfigStatus.isConfigured || isGenerating}
                  placeholder={t('repositoryCompare.followup-placeholder')}
                  aria-label={t('repositoryCompare.followup-placeholder')}
                  className="h-control-lg flex-1 text-label"
                />
                <Button
                  type="submit"
                  variant="primary"
                  size="md"
                  disabled={!aiConfigStatus.isConfigured || isGenerating || !question.trim()}
                  className="h-control-lg shrink-0 gap-1.5 px-4"
                >
                  <Send className="size-3.5" aria-hidden="true" />
                  <span>{t('repositoryCompare.send')}</span>
                </Button>
              </form>
            </div>
          </div>
        </SheetContent>
      </Sheet>

      {editingNotesRepo && (
        <RepositoryEditModal
          isOpen={Boolean(editingNotesRepo)}
          onClose={() => setEditingNotesRepo(null)}
          repository={editingNotesRepo}
          initialSection="notes"
        />
      )}
    </>
  );
};

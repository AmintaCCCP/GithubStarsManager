import React from 'react';
import {
  ArrowLeft,
  Download,
  ExternalLink,
  Maximize2,
  Minimize2,
  Ellipsis,
  PanelLeft,
  Plus,
  Settings2,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useT } from '../../../i18n/useT';
import type { Repository } from '../../../types';
import type { RepositoryChatScope, RepositoryChatSession } from '../../../types/repositoryChat';
import { Button } from '../../../components/ui/button';
import { IconTooltipButton } from '../../../components/ui/icon-tooltip';
import { Avatar } from '../../../components/ui/avatar';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../../../components/ui/dropdown-menu';

export const ChatHeader: React.FC<{
  repository: Repository;
  session: RepositoryChatSession | null;
  chatScope?: RepositoryChatScope;
  canToggleScope?: boolean;
  onScopeChange?: (scope: RepositoryChatScope) => void;
  excludePersonalNotes?: boolean;
  onToggleExcludePersonalNotes?: () => void;
  fullscreen: boolean;
  historyOpen: boolean;
  isSending?: boolean;
  isLoading?: boolean;
  onBack?: () => void;
  onNew: () => void;
  onToggleHistory: () => void;
  onToggleFullscreen: () => void;
  onOpenGithub: () => void;
  onExport: () => void;
  onSettings: () => void;
  onDelete: () => void;
}> = ({
  repository,
  session,
  chatScope = 'repository',
  canToggleScope = false,
  onScopeChange,
  excludePersonalNotes = false,
  onToggleExcludePersonalNotes,
  fullscreen,
  historyOpen,
  isSending = false,
  isLoading = false,
  onBack,
  onNew,
  onToggleHistory,
  onToggleFullscreen,
  onOpenGithub,
  onExport,
  onSettings,
  onDelete,
}) => {
  const t = useT('chat');
  const isBusy = isSending || isLoading;
  const isGlobal = chatScope === 'global';
  const stopFirstTooltip = isSending ? t('repositoryChatSheet.stop-generation-first') : undefined;
  return (
    <header className="flex h-11 shrink-0 items-center gap-1.5 border-b border-border/70">
      {onBack ? (
        <IconTooltipButton
          label={t('repositoryChatSheet.back-to-history')}
          className="h-8 w-8"
          onClick={onBack}
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        </IconTooltipButton>
      ) : null}
      <IconTooltipButton
        label={t('repositoryChatSheet.history')}
        className="h-8 w-8"
        onClick={onToggleHistory}
        aria-pressed={historyOpen}
      >
        <PanelLeft className="h-4 w-4" aria-hidden="true" />
      </IconTooltipButton>
      {isGlobal ? (
        <span className="ml-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-primary/25 bg-primary/10 text-primary">
          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
        </span>
      ) : (
        <Avatar
          src={repository.owner.avatar_url}
          alt=""
          fallbackName={repository.owner.login || repository.full_name}
          className="ml-0.5 h-6 w-6 rounded-md border border-border"
        />
      )}
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-sm font-semibold">
          {isGlobal ? t('globalChat.title') : repository.full_name}
        </h2>
      </div>
      {canToggleScope && onScopeChange ? (
        <div
          className="hidden items-center rounded-full border border-border/80 bg-muted/50 p-0.5 sm:inline-flex"
          role="group"
          aria-label={t('globalChat.scope-switch-label')}
        >
          <button
            type="button"
            disabled={isBusy}
            aria-pressed={isGlobal}
            onClick={() => onScopeChange('global')}
            className={`rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 ${
              isGlobal
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            {t('globalChat.scope-global')}
          </button>
          <button
            type="button"
            disabled={isBusy}
            aria-pressed={!isGlobal}
            onClick={() => onScopeChange('repository')}
            className={`rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 ${
              !isGlobal
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            {t('globalChat.scope-repository')}
          </button>
        </div>
      ) : null}
      {onToggleExcludePersonalNotes ? (
        <button
          type="button"
          onClick={onToggleExcludePersonalNotes}
          aria-pressed={excludePersonalNotes}
          title={t('globalChat.privacy-pill-tooltip')}
          className={`hidden items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:inline-flex ${
            excludePersonalNotes
              ? 'border-success/35 bg-success-tint text-success'
              : 'border-border/80 bg-muted/40 text-muted-foreground hover:text-foreground'
          }`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              excludePersonalNotes ? 'bg-success' : 'bg-muted-foreground/50'
            }`}
            aria-hidden="true"
          />
          <span>
            {excludePersonalNotes
              ? t('globalChat.privacy-pill-excluded')
              : t('globalChat.privacy-pill-included')}
          </span>
        </button>
      ) : null}
      {!isGlobal && session?.sourceRefSha ? (
        <a
          href={`${repository.html_url}/tree/${session.sourceRefSha}`}
          target="_blank"
          rel="noopener noreferrer"
          className="hidden rounded-md border border-border px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:inline-flex"
          title={t('repositoryChatSheet.commit-snapshot-help')}
        >
          @{session.sourceRefSha.slice(0, 7)}
        </a>
      ) : null}
      <span className="inline-flex" title={stopFirstTooltip}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-8 gap-1 px-2"
          onClick={onNew}
          disabled={isBusy}
          title={stopFirstTooltip}
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="hidden sm:inline">{t('repositoryChatSheet.new-chat')}</span>
        </Button>
      </span>
      <IconTooltipButton
        label={
          fullscreen
            ? t('repositoryChatSheet.exit-fullscreen')
            : t('repositoryChatSheet.fullscreen')
        }
        className="h-8 w-8"
        onClick={onToggleFullscreen}
      >
        {fullscreen ? (
          <Minimize2 className="h-4 w-4" aria-hidden="true" />
        ) : (
          <Maximize2 className="h-4 w-4" aria-hidden="true" />
        )}
      </IconTooltipButton>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconTooltipButton label={t('repositoryChatSheet.more-actions')} className="h-8 w-8">
            <Ellipsis className="h-4 w-4" aria-hidden="true" />
          </IconTooltipButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {!isGlobal ? (
            <DropdownMenuItem onSelect={onOpenGithub}>
              <ExternalLink className="mr-2 h-3.5 w-3.5" aria-hidden="true" />
              {t('repositoryChatSheet.open-on-github')}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onSelect={onExport} disabled={!session}>
            <Download className="mr-2 h-3.5 w-3.5" aria-hidden="true" />
            {t('repositoryChatSheet.export-markdown')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onSettings}>
            <Settings2 className="mr-2 h-3.5 w-3.5" aria-hidden="true" />
            {t('repositoryChatSheet.chat-settings')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <div role="none" title={stopFirstTooltip}>
            <DropdownMenuItem
              className="text-destructive"
              onSelect={onDelete}
              disabled={!session || isBusy}
              title={stopFirstTooltip}
            >
              <Trash2 className="mr-2 h-3.5 w-3.5" aria-hidden="true" />
              {t('repositoryChatSheet.delete-conversation')}
            </DropdownMenuItem>
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  );
};

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  GitCompare,
  LoaderCircle,
  RotateCcw,
  Sparkles,
  Star,
} from 'lucide-react';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from './ui/sheet';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { useT } from '../i18n/useT';
import { useDialog } from '../hooks/useDialog';
import { computeSkillLineDiff } from '../features/skills/application/skillsEngine';
import type { SkillFileEntry, UnifiedSkillItem } from '../types/aiSkills';
import type {
  ElectronSkillBackupEntry,
  ElectronSkillTargetDir,
} from '../types/electron-desktop-extensions';

interface SkillPreviewDrawerProps {
  skill: UnifiedSkillItem | null;
  onClose: () => void;
  isDesktop: boolean;
  roots: ElectronSkillTargetDir[];
  previewFiles: SkillFileEntry[];
  localEntryContent: string;
  loadingPreview: boolean;
  backups: ElectronSkillBackupEntry[];
  isAnalyzing: boolean;
  isSyncing: boolean;
  isRollingBack: boolean;
  isStarring: boolean;
  onAnalyze: (skill: UnifiedSkillItem, content?: string) => void;
  onInstallOrSync: (skill: UnifiedSkillItem, targetRootId: string) => void;
  onRollback: (skill: UnifiedSkillItem, backupId?: string) => void;
  onOpenDir: (dirPath: string) => void;
  onQuickStar: (repoFullName: string) => void;
}

export const SkillPreviewDrawer: React.FC<SkillPreviewDrawerProps> = ({
  skill,
  onClose,
  isDesktop,
  roots,
  previewFiles,
  localEntryContent,
  loadingPreview,
  backups,
  isAnalyzing,
  isSyncing,
  isRollingBack,
  isStarring,
  onAnalyze,
  onInstallOrSync,
  onRollback,
  onOpenDir,
  onQuickStar,
}) => {
  const t = useT('app');
  const { toast } = useDialog();
  const [activeTab, setActiveTab] = useState<'preview' | 'sync'>('preview');
  const [selectedFileIndex, setSelectedFileIndex] = useState(0);
  const [targetRootId, setTargetRootId] = useState<string>('claude');

  const availableRoots = useMemo<ElectronSkillTargetDir[]>(
    () =>
      roots.length > 0
        ? roots
        : [
            {
              id: 'claude',
              label: 'Claude Code (~/.claude/skills)',
              dirPath: '~/.claude/skills',
            },
            {
              id: 'codex',
              label: 'Codex (~/.codex/skills)',
              dirPath: '~/.codex/skills',
            },
            {
              id: 'cursor',
              label: 'Cursor (~/.cursor/rules)',
              dirPath: '~/.cursor/rules',
            },
            {
              id: 'agents',
              label: 'Agents (~/.agents/skills)',
              dirPath: '~/.agents/skills',
            },
          ],
    [roots],
  );
  const availableRootsRef = useRef(availableRoots);
  availableRootsRef.current = availableRoots;
  const skillRef = useRef(skill);
  skillRef.current = skill;

  useEffect(() => {
    setSelectedFileIndex(0);
    const currentSkill = skillRef.current;
    const currentRoots = availableRootsRef.current;
    const preferred =
      currentSkill?.local?.rootId && !currentSkill.local.isReadOnly
        ? currentSkill.local.rootId
        : null;
    if (preferred && currentRoots.some((r) => r.id === preferred)) {
      setTargetRootId(preferred);
      return;
    }
    setTargetRootId(currentRoots[0]?.id ?? 'claude');
  }, [skill?.id]);

  useEffect(() => {
    setSelectedFileIndex((index) => (index < previewFiles.length ? index : 0));
  }, [previewFiles]);

  const activeFile = previewFiles[selectedFileIndex] ?? previewFiles[0];
  const remoteEntryContent = activeFile?.content ?? '';
  const displayedContent = remoteEntryContent || localEntryContent;
  const isLocalEntryFile = Boolean(
    activeFile &&
    skill?.local?.entryFileName &&
    activeFile.relativePath === skill.local.entryFileName,
  );

  const diffLines = useMemo(() => {
    if (!skill?.remote || !skill?.local || !isLocalEntryFile) return [];
    return computeSkillLineDiff(localEntryContent, remoteEntryContent);
  }, [skill?.remote, skill?.local, isLocalEntryFile, localEntryContent, remoteEntryContent]);

  const handleCopy = async () => {
    if (!displayedContent) return;
    try {
      await navigator.clipboard.writeText(displayedContent);
      toast(t('aiSkills.copied'), 'success');
    } catch {
      toast(t('aiSkills.copy-failed'), 'error');
    }
  };

  return (
    <Sheet open={Boolean(skill)} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        closeLabel={t('syncModeChoiceModal.close')}
        aria-describedby={undefined}
        className="flex w-[min(92vw,680px)] max-w-[680px] flex-col gap-0 p-0"
      >
        {skill && (
          <>
            <SheetHeader className="border-b border-subtle px-5 py-4 pr-12">
              <div className="flex items-center gap-2">
                <SheetTitle className="truncate text-title-sm font-semibold text-foreground">
                  {skill.name}
                </SheetTitle>
                <Badge variant="secondary" className="shrink-0 text-caption">
                  {t(`aiSkills.status-${skill.status}`)}
                </Badge>
              </div>
              {skill.sourceRepo && (
                <div className="mt-1 flex items-center gap-2 text-caption text-tertiary">
                  <span className="font-mono">{skill.sourceRepo}</span>
                  {skill.remote?.repoHtmlUrl && (
                    <a
                      href={skill.remote.repoHtmlUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-0.5 text-accent-text hover:underline"
                    >
                      <ExternalLink className="size-3" />
                      <span>GitHub</span>
                    </a>
                  )}
                </div>
              )}
            </SheetHeader>

            {/* Drawer Tab Bar */}
            <div className="flex items-center justify-between border-b border-subtle px-5 py-2">
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant={activeTab === 'preview' ? 'primary' : 'ghost'}
                  onClick={() => setActiveTab('preview')}
                >
                  {t('aiSkills.tab-preview')}
                </Button>
                {isDesktop && (
                  <Button
                    type="button"
                    size="sm"
                    variant={activeTab === 'sync' ? 'primary' : 'ghost'}
                    onClick={() => setActiveTab('sync')}
                  >
                    <GitCompare className="size-3.5" />
                    <span>{t('aiSkills.tab-local-sync')}</span>
                  </Button>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={isAnalyzing}
                  onClick={() => onAnalyze(skill, displayedContent)}
                >
                  {isAnalyzing ? (
                    <LoaderCircle className="size-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="size-3.5 text-accent-text" />
                  )}
                  <span>{t('aiSkills.analyze-single')}</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={!displayedContent}
                  onClick={() => void handleCopy()}
                >
                  <Copy className="size-3.5" />
                  <span>{t('aiSkills.copy')}</span>
                </Button>
              </div>
            </div>

            {/* Body */}
            <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
              {/* AI Summary & Tags */}
              <div className="rounded-md border border-subtle bg-sunken/50 p-3 space-y-2">
                <p className="text-label-sm text-foreground">{skill.description}</p>
                {skill.aiAnalysis?.tags && skill.aiAnalysis.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {skill.aiAnalysis.tags.map((tag) => (
                      <Badge key={tag} variant="secondary" className="text-caption">
                        {tag}
                      </Badge>
                    ))}
                  </div>
                )}
                {skill.status === 'local_only' && skill.sourceRepo && (
                  <div className="pt-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isStarring}
                      onClick={() => onQuickStar(skill.sourceRepo!)}
                    >
                      <Star className="size-3.5" />
                      <span>{t('aiSkills.quick-star-repo', { repo: skill.sourceRepo })}</span>
                    </Button>
                  </div>
                )}
              </div>

              {loadingPreview ? (
                <div className="flex items-center justify-center py-12 text-label-sm text-tertiary">
                  <LoaderCircle className="mr-2 size-4 animate-spin" />
                  <span>{t('aiSkills.loading-preview')}</span>
                </div>
              ) : activeTab === 'preview' ? (
                <div className="space-y-3">
                  {previewFiles.length > 1 && (
                    <div className="flex flex-wrap gap-1.5">
                      {previewFiles.map((file, idx) => (
                        <Button
                          key={file.path}
                          type="button"
                          size="sm"
                          variant={idx === selectedFileIndex ? 'secondary' : 'ghost'}
                          className="h-7 font-mono text-caption"
                          onClick={() => setSelectedFileIndex(idx)}
                        >
                          {file.relativePath}
                        </Button>
                      ))}
                    </div>
                  )}
                  <pre className="max-h-[460px] overflow-auto rounded-md border border-subtle bg-sunken p-3.5 font-mono text-caption leading-5 text-foreground whitespace-pre-wrap">
                    {displayedContent || t('aiSkills.empty-preview')}
                  </pre>
                </div>
              ) : (
                <div className="space-y-4">
                  {skill.local && (
                    <div className="flex items-center justify-between gap-2 rounded-md border border-subtle bg-paper px-3 py-2 text-caption">
                      <div className="min-w-0">
                        <div className="font-medium text-foreground">
                          {t('aiSkills.local-path-label')} ({skill.local.rootLabel})
                        </div>
                        <div
                          className="truncate font-mono text-tertiary"
                          title={skill.local.dirPath}
                        >
                          {skill.local.dirPath}
                        </div>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => onOpenDir(skill.local!.dirPath)}
                      >
                        <FolderOpen className="size-3.5" />
                        <span>{t('aiSkills.open-folder')}</span>
                      </Button>
                    </div>
                  )}

                  {skill.remote && (
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-label-sm font-medium text-foreground">
                          {t('aiSkills.target-directory')}
                        </span>
                        <Select value={targetRootId} onValueChange={setTargetRootId}>
                          <SelectTrigger className="h-8 w-56 text-label-sm">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {availableRoots.map((root) => (
                              <SelectItem key={root.id} value={root.id}>
                                {root.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <Button
                          type="button"
                          size="sm"
                          variant="primary"
                          disabled={isSyncing}
                          onClick={() => onInstallOrSync(skill, targetRootId)}
                        >
                          {isSyncing ? (
                            <LoaderCircle className="size-3.5 animate-spin" />
                          ) : (
                            <Download className="size-3.5" />
                          )}
                          <span>
                            {skill.local
                              ? t('aiSkills.update-local')
                              : t('aiSkills.install-to-local')}
                          </span>
                        </Button>
                      </div>

                      {diffLines.length > 0 && (
                        <div>
                          <p className="mb-1.5 text-caption font-medium text-secondary">
                            {t('aiSkills.diff-preview')}
                          </p>
                          <pre className="max-h-72 overflow-auto rounded-md border border-subtle bg-sunken p-3 font-mono text-caption leading-5">
                            {diffLines.slice(0, 200).map((line, index) => (
                              <div
                                key={index}
                                className={
                                  line.type === 'add'
                                    ? 'bg-success-tint/50 text-success'
                                    : line.type === 'remove'
                                      ? 'bg-destructive-tint/50 text-destructive'
                                      : 'text-secondary'
                                }
                              >
                                {line.type === 'add' ? '+ ' : line.type === 'remove' ? '- ' : '  '}
                                {line.text}
                              </div>
                            ))}
                          </pre>
                        </div>
                      )}
                    </div>
                  )}

                  {backups.length > 0 && (
                    <div className="flex items-center justify-between rounded-md border border-subtle bg-sunken/40 px-3 py-2">
                      <div className="text-caption text-secondary">
                        {t('aiSkills.backups-available', { count: backups.length })}
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={isRollingBack}
                        onClick={() => onRollback(skill, backups[0]?.id)}
                      >
                        <RotateCcw className="size-3.5" />
                        <span>{t('aiSkills.rollback')}</span>
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
};

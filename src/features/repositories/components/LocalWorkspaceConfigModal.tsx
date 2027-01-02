import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FolderGit2,
  FolderPlus,
  GitBranch,
  LoaderCircle,
  RefreshCw,
  Square,
  Terminal,
  Trash2,
  TriangleAlert,
  X,
} from 'lucide-react';
import { useT } from '../../../i18n/useT';
import {
  useLocalWorkspacePlugin,
  type LocalWorkspacePreviewScanResult,
  type LocalWorkspaceRootStatus,
} from '../hooks/useLocalWorkspacePlugin';
import type {
  LocalRepoMatch,
  LocalRepoSyncItemResult,
  LocalWorkspaceConfig,
} from '../../../store/slices/localWorkspaceSlice';
import { Modal } from '../../../components/Modal';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { FormField } from '../../../components/ui/form-field';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../../components/ui/select';

type GitStatusFilter = 'all' | 'behind' | 'dirty' | 'clean';

function mergeDirsWithManualInput(dirs: string[], manualInput: string): string[] {
  const trimmed = manualInput.trim();
  if (!trimmed || dirs.includes(trimmed)) {
    return dirs;
  }
  return [...dirs, trimmed];
}

export const LocalWorkspaceConfigModal: React.FC = () => {
  const t = useT('repositories');
  const {
    localWorkspace,
    selectDirectory,
    saveWorkspaceConfig,
    previewScanWorkspace,
    openInEditor,
    openInTerminal,
    refreshGitStatus,
    pullLocalRepo,
    batchSyncLocalRepos,
    cancelBatchSync,
    clearBatchSync,
    setConfigModalOpen,
  } = useLocalWorkspacePlugin();

  const [statusFilter, setStatusFilter] = useState<GitStatusFilter>('all');

  const [draft, setDraft] = useState<LocalWorkspaceConfig>(() =>
    structuredClone(localWorkspace.config),
  );
  const [baselineConfig, setBaselineConfig] = useState<LocalWorkspaceConfig>(() =>
    structuredClone(localWorkspace.config),
  );
  const [manualRootInput, setManualRootInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [previewScanning, setPreviewScanning] = useState(false);
  const [previewResult, setPreviewResult] = useState<LocalWorkspacePreviewScanResult | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const previewRequestIdRef = useRef(0);
  const latestConfigRef = useRef(localWorkspace.config);
  latestConfigRef.current = localWorkspace.config;
  const prevOpenRef = useRef(localWorkspace.configModalOpen);
  const appliedConfigRef = useRef(localWorkspace.config);
  const manualPathHintId = useId();
  const statusFilterTabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = localWorkspace.configModalOpen;

    if (localWorkspace.configModalOpen && !wasOpen) {
      previewRequestIdRef.current += 1;
      setPreviewScanning(false);
      const snapshot = structuredClone(latestConfigRef.current);
      appliedConfigRef.current = latestConfigRef.current;
      setDraft(snapshot);
      setBaselineConfig(snapshot);
      setManualRootInput('');
      setPreviewResult(null);
      setInlineError(null);
    } else if (!localWorkspace.configModalOpen && wasOpen) {
      previewRequestIdRef.current += 1;
      setPreviewScanning(false);
    }
  }, [localWorkspace.configModalOpen]);

  useEffect(
    () => () => {
      previewRequestIdRef.current += 1;
    },
    [],
  );

  const hasUnsavedChanges = useMemo(() => {
    if (manualRootInput.trim().length > 0) return true;
    return (
      draft.defaultEditor !== baselineConfig.defaultEditor ||
      draft.defaultTerminal !== baselineConfig.defaultTerminal ||
      draft.customEditorCommand !== baselineConfig.customEditorCommand ||
      draft.cloneProtocol !== baselineConfig.cloneProtocol ||
      draft.dirs.length !== baselineConfig.dirs.length ||
      draft.dirs.some((dir, idx) => dir !== baselineConfig.dirs[idx])
    );
  }, [baselineConfig, draft, manualRootInput]);

  useEffect(() => {
    if (!localWorkspace.configModalOpen) return;
    if (appliedConfigRef.current === localWorkspace.config) return;
    if (hasUnsavedChanges) return;

    const snapshot = structuredClone(localWorkspace.config);
    appliedConfigRef.current = localWorkspace.config;
    previewRequestIdRef.current += 1;
    setPreviewScanning(false);
    setDraft(snapshot);
    setBaselineConfig(snapshot);
    setPreviewResult(null);
  }, [hasUnsavedChanges, localWorkspace.config, localWorkspace.configModalOpen]);

  const invalidatePreviewScan = () => {
    previewRequestIdRef.current += 1;
    setPreviewScanning(false);
  };

  const rootStatusByInput = useMemo(() => {
    const map = new Map<string, LocalWorkspaceRootStatus>();
    if (previewResult?.rootStatuses) {
      for (const status of previewResult.rootStatuses) {
        map.set(status.input, status);
        map.set(status.resolvedPath, status);
      }
    }
    return map;
  }, [previewResult]);

  const handleBrowseAndAddRoot = async () => {
    if (saving) return;
    const selected = await selectDirectory();
    if (!selected || saving) return;
    invalidatePreviewScan();
    setInlineError(null);
    setPreviewResult(null);
    setDraft((prev) => ({
      ...prev,
      dirs: prev.dirs.includes(selected) ? prev.dirs : [...prev.dirs, selected],
    }));
  };

  const handleAddManualRoot = () => {
    if (saving) return;
    const trimmed = manualRootInput.trim();
    if (!trimmed) return;
    invalidatePreviewScan();
    setInlineError(null);
    setPreviewResult(null);
    setDraft((prev) => ({
      ...prev,
      dirs: prev.dirs.includes(trimmed) ? prev.dirs : [...prev.dirs, trimmed],
    }));
    setManualRootInput('');
  };

  const handleRemoveRoot = (rootToRemove: string) => {
    if (saving) return;
    invalidatePreviewScan();
    setInlineError(null);
    setPreviewResult(null);
    setDraft((prev) => ({
      ...prev,
      dirs: prev.dirs.filter((dir) => dir !== rootToRemove),
    }));
  };

  const handlePreviewScan = async () => {
    if (saving) return;
    const dirsToScan = mergeDirsWithManualInput(draft.dirs, manualRootInput);
    if (dirsToScan.length === 0) return;
    const requestId = previewRequestIdRef.current + 1;
    previewRequestIdRef.current = requestId;
    setInlineError(null);
    setPreviewScanning(true);
    try {
      const result = await previewScanWorkspace(dirsToScan);
      if (requestId !== previewRequestIdRef.current) return;
      if (!result.success) {
        setInlineError(result.errorMessage || t('localWorkspace.toast-scan-failed'));
        return;
      }
      setPreviewResult(result);
    } finally {
      if (requestId === previewRequestIdRef.current) {
        setPreviewScanning(false);
      }
    }
  };

  const handleSave = async () => {
    if (saving) return;
    const mergedDirs = mergeDirsWithManualInput(draft.dirs, manualRootInput);
    const nextDraft: LocalWorkspaceConfig = {
      ...draft,
      dirs: mergedDirs,
    };
    if (mergedDirs !== draft.dirs) {
      setDraft(nextDraft);
      setManualRootInput('');
    }
    setInlineError(null);
    setSaving(true);
    try {
      const saved = await saveWorkspaceConfig(nextDraft);
      if (saved) {
        setConfigModalOpen(false);
      } else {
        setInlineError(t('localWorkspace.save-error-banner'));
      }
    } catch (error) {
      setInlineError(
        error instanceof Error && error.message
          ? error.message
          : t('localWorkspace.save-error-banner'),
      );
    } finally {
      setSaving(false);
    }
  };

  const detectedRepos = useMemo(
    () =>
      Object.values(localWorkspace.repoPathMap).sort((a, b) =>
        a.repoFullName.localeCompare(b.repoFullName),
      ),
    [localWorkspace.repoPathMap],
  );
  const detectedRepoCount = detectedRepos.length;
  const effectiveDirCount = mergeDirsWithManualInput(draft.dirs, manualRootInput).length;

  const statusCounts = useMemo(() => {
    let behind = 0;
    let dirty = 0;
    let clean = 0;
    for (const repo of detectedRepos) {
      const gs = repo.gitStatus;
      if (gs?.dirty) dirty += 1;
      if ((gs?.behind ?? 0) > 0) behind += 1;
      if (gs && !gs.dirty && gs.behind === 0 && !gs.error) clean += 1;
    }
    return { all: detectedRepos.length, behind, dirty, clean };
  }, [detectedRepos]);

  const filteredRepos = useMemo(() => {
    if (statusFilter === 'all') return detectedRepos;
    if (statusFilter === 'behind') {
      return detectedRepos.filter((r) => (r.gitStatus?.behind ?? 0) > 0);
    }
    if (statusFilter === 'dirty') {
      return detectedRepos.filter((r) => Boolean(r.gitStatus?.dirty));
    }
    return detectedRepos.filter(
      (r) => Boolean(r.gitStatus) && !r.gitStatus?.dirty && (r.gitStatus?.behind ?? 0) === 0,
    );
  }, [detectedRepos, statusFilter]);

  const batchSync = localWorkspace.batchSync;
  const isBatchRunning = Boolean(batchSync?.running);
  const showBatchDrawer = Boolean(batchSync && (batchSync.running || batchSync.results.length > 0));
  const isCheckingStatus = Boolean(localWorkspace.checkingGitStatus);
  const syncingRepoFullName = localWorkspace.syncingRepoFullName ?? null;

  const formatSkipReason = (reason?: LocalRepoSyncItemResult['reason']) => {
    if (reason === 'dirty_worktree') return t('localWorkspace.skip-reason-dirty');
    if (reason === 'diverged') return t('localWorkspace.skip-reason-diverged');
    if (reason === 'no_upstream') return t('localWorkspace.skip-reason-no-upstream');
    if (reason === 'detached_head') return t('localWorkspace.skip-reason-detached');
    if (reason === 'canceled') return t('localWorkspace.skip-reason-canceled');
    return '';
  };

  const handleBatchFetch = () => {
    const targets = filteredRepos.length > 0 ? filteredRepos : detectedRepos;
    if (targets.length === 0) return;
    void batchSyncLocalRepos?.(targets, 'fetch');
  };

  const handleBatchPull = () => {
    const targets =
      statusFilter === 'all'
        ? detectedRepos.filter((r) => !r.gitStatus || r.gitStatus.behind > 0 || r.gitStatus.dirty)
        : filteredRepos;
    const pullList = targets.length > 0 ? targets : detectedRepos;
    if (pullList.length === 0) return;
    void batchSyncLocalRepos?.(pullList, 'pull');
  };

  const renderRepoStatusBadges = (repo: LocalRepoMatch) => {
    const gs = repo.gitStatus;
    if (!gs) {
      return (
        <span className="rounded-xs bg-sunken px-1.5 py-0.5 text-[11px] text-tertiary">
          {t('localWorkspace.status-unchecked')}
        </span>
      );
    }
    if (gs.error) {
      return (
        <span
          className="rounded-xs bg-destructive-tint px-1.5 py-0.5 text-[11px] text-destructive"
          title={gs.error}
        >
          {t('localWorkspace.status-error')}
        </span>
      );
    }
    const dirtyTotal = gs.stagedCount + gs.modifiedCount + gs.untrackedCount;
    return (
      <div className="flex flex-wrap items-center gap-1">
        {gs.behind > 0 && (
          <span className="rounded-xs bg-accent-tint px-1.5 py-0.5 font-mono text-[11px] font-medium text-accent-text tabular-nums">
            ↓{gs.behind}
          </span>
        )}
        {gs.ahead > 0 && (
          <span className="rounded-xs bg-accent-tint px-1.5 py-0.5 font-mono text-[11px] font-medium text-accent-text tabular-nums">
            ↑{gs.ahead}
          </span>
        )}
        {gs.dirty && (
          <span className="rounded-xs bg-warning-tint px-1.5 py-0.5 text-[11px] font-medium text-warning tabular-nums">
            {t('localWorkspace.status-dirty-pill', { count: dirtyTotal })}
          </span>
        )}
        {!gs.dirty && gs.behind === 0 && gs.ahead === 0 && (
          <span className="rounded-xs bg-success-tint px-1.5 py-0.5 text-[11px] font-medium text-success">
            {t('localWorkspace.status-clean')}
          </span>
        )}
      </div>
    );
  };

  const editorOptions =
    localWorkspace.detectedEditors.length > 0
      ? localWorkspace.detectedEditors
      : [
          { id: 'vscode', name: 'VS Code', command: 'code', available: true },
          { id: 'cursor', name: 'Cursor', command: 'cursor', available: true },
          { id: 'windsurf', name: 'Windsurf', command: 'windsurf', available: true },
          { id: 'zed', name: 'Zed', command: 'zed', available: true },
          { id: 'webstorm', name: 'WebStorm', command: 'webstorm', available: true },
        ];

  const terminalOptions =
    localWorkspace.detectedTerminals.length > 0
      ? localWorkspace.detectedTerminals
      : [
          {
            id: 'default',
            name: t('localWorkspace.system-terminal'),
            command: 'default',
            available: true,
          },
        ];

  return (
    <Modal
      isOpen={localWorkspace.configModalOpen}
      onClose={() => setConfigModalOpen(false)}
      title={
        <span className="flex items-center gap-2">
          <FolderGit2 className="size-4 text-accent-text" aria-hidden="true" />
          <span>{t('localWorkspace.modal-title')}</span>
        </span>
      }
      maxWidth={detectedRepoCount > 0 || showBatchDrawer ? 'max-w-4xl' : 'max-w-xl'}
      scrollable
      dialogTestId="local-workspace-config-modal"
      closeDisabled={saving}
      hasUnsavedChanges={hasUnsavedChanges}
      footer={({ requestClose }) => (
        <div className="flex items-center justify-end gap-2">
          <Button type="button" variant="outline" disabled={saving} onClick={requestClose}>
            {t('localWorkspace.cancel')}
          </Button>
          <Button
            type="button"
            variant="primary"
            disabled={saving}
            onClick={() => void handleSave()}
            data-testid="local-workspace-save-btn"
          >
            {t('localWorkspace.save')}
          </Button>
        </div>
      )}
    >
      <div className="space-y-4">
        <p className="text-caption text-secondary">{t('localWorkspace.modal-desc')}</p>

        {inlineError && (
          <div
            role="alert"
            data-testid="local-workspace-inline-error"
            className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive-tint/40 px-3 py-2 text-caption text-destructive"
          >
            <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{inlineError}</span>
          </div>
        )}

        {/* Workspace Root Directories */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-caption font-semibold text-foreground">
              {t('localWorkspace.roots-label')}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 gap-1.5 text-caption"
              disabled={saving}
              onClick={() => void handleBrowseAndAddRoot()}
            >
              <FolderPlus className="size-3.5" aria-hidden="true" />
              <span>{t('localWorkspace.add-folder')}</span>
            </Button>
          </div>

          <div className="flex gap-1.5">
            <Input
              value={manualRootInput}
              onChange={(event) => {
                if (saving) return;
                setManualRootInput(event.target.value);
                if (inlineError) setInlineError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  handleAddManualRoot();
                }
              }}
              disabled={saving}
              placeholder={t('localWorkspace.manual-path-placeholder')}
              aria-label={t('localWorkspace.manual-path-label')}
              aria-describedby={manualPathHintId}
              className="h-8 flex-1 font-mono text-caption"
              data-testid="local-workspace-manual-input"
            />
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-8 text-caption"
              disabled={saving || !manualRootInput.trim()}
              onClick={handleAddManualRoot}
            >
              {t('localWorkspace.add-path-btn')}
            </Button>
          </div>
          <p id={manualPathHintId} className="text-[11px] text-tertiary">
            {t('localWorkspace.manual-path-hint')}
          </p>

          {draft.dirs.length === 0 ? (
            <div className="rounded-md border border-dashed border-subtle bg-paper px-3 py-4 text-center text-caption text-tertiary">
              {t('localWorkspace.no-roots')}
            </div>
          ) : (
            <ul className="divide-y divide-subtle rounded-md border border-subtle bg-paper">
              {draft.dirs.map((dir) => {
                const status = rootStatusByInput.get(dir);
                return (
                  <li
                    key={dir}
                    className="flex items-center justify-between gap-2 px-3 py-2 text-caption"
                  >
                    <span className="min-w-0 flex-1 truncate font-mono text-foreground" title={dir}>
                      {dir}
                    </span>
                    <div className="flex shrink-0 items-center gap-2">
                      {status &&
                        (status.valid ? (
                          <span
                            data-testid="local-workspace-root-valid"
                            className="inline-flex h-5 items-center rounded-xs bg-success-tint px-1.5 text-[11px] font-medium text-success tabular-nums"
                          >
                            {t('localWorkspace.root-status-valid', { count: status.repoCount })}
                          </span>
                        ) : (
                          <span
                            data-testid="local-workspace-root-invalid"
                            className="inline-flex h-5 items-center rounded-xs bg-destructive-tint px-1.5 text-[11px] font-medium text-destructive"
                          >
                            {status.reason === 'not_directory'
                              ? t('localWorkspace.root-status-not-dir')
                              : status.reason === 'permission_denied'
                                ? t('localWorkspace.root-status-permission-denied')
                                : t('localWorkspace.root-status-missing')}
                          </span>
                        ))}
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        disabled={saving}
                        onClick={() => handleRemoveRoot(dir)}
                        aria-label={t('localWorkspace.remove-folder')}
                      >
                        <Trash2 className="size-3.5 text-destructive" aria-hidden="true" />
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Preferred Editor & Terminal */}
        <div className="grid grid-cols-2 gap-3">
          <FormField
            label={t('localWorkspace.preferred-editor')}
            labelClassName="text-caption"
            className="space-y-1"
          >
            {(controlProps) => (
              <Select
                value={draft.defaultEditor}
                onValueChange={(value) => {
                  if (saving) return;
                  setDraft((prev) => ({ ...prev, defaultEditor: value }));
                }}
                disabled={saving}
              >
                <SelectTrigger {...controlProps} className="h-control bg-paper">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {editorOptions.map((editor) => (
                    <SelectItem key={editor.id} value={editor.id}>
                      {editor.name}
                      {editor.available ? '' : ` (${t('localWorkspace.not-detected')})`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </FormField>

          <FormField
            label={t('localWorkspace.preferred-terminal')}
            labelClassName="text-caption"
            className="space-y-1"
          >
            {(controlProps) => (
              <Select
                value={draft.defaultTerminal}
                onValueChange={(value) => {
                  if (saving) return;
                  setDraft((prev) => ({ ...prev, defaultTerminal: value }));
                }}
                disabled={saving}
              >
                <SelectTrigger {...controlProps} className="h-control bg-paper">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {terminalOptions.map((term) => (
                    <SelectItem key={term.id} value={term.id}>
                      {term.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </FormField>
        </div>

        {/* Draft Sandbox Preview Scan Bar */}
        <div className="flex items-center justify-between gap-2 rounded-md border border-subtle bg-paper px-3 py-2 text-caption text-secondary">
          <span data-testid="local-workspace-preview-summary">
            {previewResult
              ? previewResult.invalidRoots.length > 0
                ? t('localWorkspace.preview-summary-with-invalid', {
                    count: previewResult.matches.length,
                    invalid: previewResult.invalidRoots.length,
                  })
                : t('localWorkspace.preview-summary', {
                    count: previewResult.matches.length,
                  })
              : t('localWorkspace.scanned-count', { count: detectedRepoCount })}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 shrink-0 gap-1.5 text-caption"
            disabled={saving || previewScanning || effectiveDirCount === 0}
            onClick={() => void handlePreviewScan()}
            data-testid="local-workspace-preview-btn"
          >
            <RefreshCw
              className={`size-3.5 ${previewScanning ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>{t('localWorkspace.preview-scan-draft')}</span>
          </Button>
        </div>

        {/* Local Repository Git Status Overview & Batch Sync */}
        {detectedRepoCount > 0 && (
          <div
            data-testid="local-workspace-git-section"
            className={`grid gap-3 pt-1 ${showBatchDrawer ? 'grid-cols-12' : 'grid-cols-1'}`}
          >
            <div className={showBatchDrawer ? 'col-span-7 space-y-2.5' : 'space-y-2.5'}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-caption font-semibold text-foreground">
                  {t('localWorkspace.git-status-section-title')}
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 gap-1.5 text-caption"
                    disabled={isCheckingStatus || isBatchRunning}
                    onClick={() => void refreshGitStatus?.()}
                    data-testid="local-workspace-refresh-git-btn"
                  >
                    <RefreshCw
                      className={`size-3 ${isCheckingStatus ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    <span>{t('localWorkspace.refresh-git-status')}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 gap-1.5 text-caption"
                    disabled={isBatchRunning || detectedRepoCount === 0}
                    onClick={handleBatchFetch}
                    data-testid="local-workspace-batch-fetch-btn"
                  >
                    <RefreshCw
                      className={`size-3 ${isBatchRunning && batchSync?.mode === 'fetch' ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    <span>{t('localWorkspace.check-remote-updates')}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    className="h-7 gap-1.5 text-caption"
                    disabled={isBatchRunning || detectedRepoCount === 0}
                    onClick={handleBatchPull}
                    data-testid="local-workspace-batch-pull-btn"
                  >
                    <Download className="size-3" aria-hidden="true" />
                    <span>{t('localWorkspace.batch-safe-pull')}</span>
                  </Button>
                </div>
              </div>

              {/* Status Filter Pills */}
              <div
                className="flex flex-wrap items-center gap-1.5"
                role="tablist"
                aria-label={t('localWorkspace.git-status-filter-label')}
              >
                {(
                  [
                    { id: 'all', label: t('localWorkspace.filter-all'), count: statusCounts.all },
                    {
                      id: 'behind',
                      label: t('localWorkspace.filter-behind'),
                      count: statusCounts.behind,
                    },
                    {
                      id: 'dirty',
                      label: t('localWorkspace.filter-dirty'),
                      count: statusCounts.dirty,
                    },
                    {
                      id: 'clean',
                      label: t('localWorkspace.filter-clean'),
                      count: statusCounts.clean,
                    },
                  ] as const
                ).map((tab, index, tabs) => {
                  const active = statusFilter === tab.id;
                  return (
                    <button
                      key={tab.id}
                      ref={(el) => {
                        statusFilterTabRefs.current[index] = el;
                      }}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      tabIndex={active ? 0 : -1}
                      data-testid={`local-workspace-filter-${tab.id}`}
                      onClick={() => setStatusFilter(tab.id)}
                      onKeyDown={(event) => {
                        let nextIndex = -1;
                        if (event.key === 'ArrowRight') {
                          nextIndex = (index + 1) % tabs.length;
                        } else if (event.key === 'ArrowLeft') {
                          nextIndex = (index - 1 + tabs.length) % tabs.length;
                        } else if (event.key === 'Home') {
                          nextIndex = 0;
                        } else if (event.key === 'End') {
                          nextIndex = tabs.length - 1;
                        }
                        if (nextIndex >= 0) {
                          event.preventDefault();
                          setStatusFilter(tabs[nextIndex].id);
                          statusFilterTabRefs.current[nextIndex]?.focus();
                        }
                      }}
                      className={`inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                        active
                          ? 'border-accent-text/40 bg-accent-tint text-accent-text'
                          : 'border-subtle bg-paper text-secondary hover:bg-fill-hover hover:text-foreground'
                      }`}
                    >
                      <span>{tab.label}</span>
                      <span className="tabular-nums opacity-80">{tab.count}</span>
                    </button>
                  );
                })}
              </div>

              {/* Filtered Local Repos List */}
              {filteredRepos.length === 0 ? (
                <div className="rounded-md border border-dashed border-subtle bg-paper px-3 py-4 text-center text-caption text-tertiary">
                  {t('localWorkspace.filter-empty')}
                </div>
              ) : (
                <ul
                  data-testid="local-workspace-repo-list"
                  className="max-h-60 divide-y divide-subtle overflow-y-auto rounded-md border border-subtle bg-paper"
                >
                  {filteredRepos.map((repo) => {
                    const isPulling =
                      syncingRepoFullName?.toLowerCase() === repo.repoFullName.toLowerCase();
                    return (
                      <li
                        key={repo.repoFullName}
                        data-testid={`local-workspace-repo-row-${repo.repoFullName}`}
                        className="flex items-center justify-between gap-2 px-3 py-2 text-caption"
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center gap-2">
                            <span
                              className="truncate font-medium text-foreground"
                              title={repo.repoFullName}
                            >
                              {repo.repoFullName}
                            </span>
                            <span className="inline-flex shrink-0 items-center gap-0.5 rounded-xs bg-sunken px-1.5 py-0.5 font-mono text-[11px] text-secondary">
                              <GitBranch className="size-2.5" aria-hidden="true" />
                              <span>{repo.gitStatus?.branch || repo.branch || 'HEAD'}</span>
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            {renderRepoStatusBadges(repo)}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            disabled={isPulling || isBatchRunning}
                            onClick={() => void pullLocalRepo?.(repo)}
                            title={t('localWorkspace.pull-latest')}
                            aria-label={`${t('localWorkspace.pull-latest')} ${repo.repoFullName}`}
                          >
                            {isPulling ? (
                              <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <Download className="size-3.5" aria-hidden="true" />
                            )}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            onClick={() => void openInEditor?.(repo.path)}
                            title={t('localWorkspace.open-in-editor')}
                            aria-label={`${t('localWorkspace.open-in-editor')} ${repo.repoFullName}`}
                          >
                            <FolderGit2 className="size-3.5" aria-hidden="true" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            onClick={() => void openInTerminal?.(repo.path)}
                            title={t('localWorkspace.open-in-terminal')}
                            aria-label={`${t('localWorkspace.open-in-terminal')} ${repo.repoFullName}`}
                          >
                            <Terminal className="size-3.5" aria-hidden="true" />
                          </Button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {/* Batch Sync Progress Drawer */}
            {showBatchDrawer && batchSync && (
              <aside
                data-testid="local-workspace-batch-drawer"
                className="col-span-5 flex flex-col rounded-md border border-subtle bg-sunken p-3 text-caption"
              >
                <div className="flex items-center justify-between gap-2 pb-2">
                  <span className="font-semibold text-foreground">
                    {t('localWorkspace.batch-sync-drawer-title')}
                  </span>
                  <div className="flex items-center gap-1">
                    {batchSync.running ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-6 gap-1 px-2 text-[11px]"
                        onClick={() => cancelBatchSync?.()}
                        data-testid="local-workspace-cancel-batch-btn"
                      >
                        <Square className="size-2.5" aria-hidden="true" />
                        <span>{t('localWorkspace.cancel-remaining')}</span>
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        onClick={() => clearBatchSync?.()}
                        aria-label={t('localWorkspace.close-drawer')}
                      >
                        <X className="size-3.5" aria-hidden="true" />
                      </Button>
                    )}
                  </div>
                </div>

                <div className="mb-2 space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-secondary tabular-nums">
                    <span>
                      {batchSync.running
                        ? t('localWorkspace.batch-progress-running', {
                            completed: batchSync.completed,
                            total: batchSync.total,
                          })
                        : t('localWorkspace.batch-progress-done', {
                            completed: batchSync.completed,
                            total: batchSync.total,
                          })}
                    </span>
                    <span>
                      {batchSync.total > 0
                        ? `${Math.round((batchSync.completed / batchSync.total) * 100)}%`
                        : '0%'}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-fill-hover">
                    <div
                      className="h-full rounded-full bg-accent-solid transition-all"
                      style={{
                        width: `${batchSync.total > 0 ? Math.round((batchSync.completed / batchSync.total) * 100) : 0}%`,
                      }}
                    />
                  </div>
                </div>

                <ul className="max-h-56 flex-1 space-y-1.5 overflow-y-auto pr-0.5">
                  {batchSync.results.map((item) => {
                    const skipText = formatSkipReason(item.reason);
                    return (
                      <li
                        key={item.repoFullName}
                        data-testid={`batch-sync-item-${item.repoFullName}`}
                        className="rounded-sm border border-subtle bg-paper px-2 py-1.5"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="truncate font-medium text-foreground">
                            {item.repoFullName}
                          </span>
                          <span className="shrink-0">
                            {item.status === 'running' ? (
                              <LoaderCircle
                                className="size-3.5 animate-spin text-accent-text"
                                aria-hidden="true"
                              />
                            ) : item.status === 'updated' || item.status === 'up_to_date' ? (
                              <CheckCircle2 className="size-3.5 text-success" aria-hidden="true" />
                            ) : item.status === 'skipped' ? (
                              <TriangleAlert className="size-3.5 text-warning" aria-hidden="true" />
                            ) : item.status === 'failed' ? (
                              <TriangleAlert
                                className="size-3.5 text-destructive"
                                aria-hidden="true"
                              />
                            ) : null}
                          </span>
                        </div>
                        <div className="mt-0.5 flex items-center justify-between gap-1 text-[11px] text-secondary">
                          <span className="truncate">
                            {item.status === 'updated'
                              ? t('localWorkspace.batch-item-updated')
                              : item.status === 'up_to_date'
                                ? t('localWorkspace.batch-item-up-to-date')
                                : item.status === 'skipped'
                                  ? skipText || t('localWorkspace.batch-item-skipped')
                                  : item.status === 'failed'
                                    ? item.message || t('localWorkspace.batch-item-failed')
                                    : item.status === 'running'
                                      ? t('localWorkspace.batch-item-running')
                                      : t('localWorkspace.batch-item-pending')}
                          </span>
                          {(item.status === 'skipped' || item.status === 'failed') &&
                            item.reason !== 'canceled' && (
                              <div className="flex shrink-0 items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => void openInEditor?.(item.path)}
                                  className="rounded-xs px-1 py-0.5 text-[11px] font-medium text-accent-text hover:bg-accent-tint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                >
                                  {t('localWorkspace.open-in-editor-short')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void openInTerminal?.(item.path)}
                                  className="rounded-xs px-1 py-0.5 text-[11px] font-medium text-secondary hover:bg-fill-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                >
                                  {t('localWorkspace.open-in-terminal-short')}
                                </button>
                              </div>
                            )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </aside>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
};

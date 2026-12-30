import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { FolderPlus, RefreshCw, Trash2, FolderGit2, TriangleAlert } from 'lucide-react';
import { useT } from '../../../i18n/useT';
import {
  useLocalWorkspacePlugin,
  type LocalWorkspacePreviewScanResult,
  type LocalWorkspaceRootStatus,
} from '../hooks/useLocalWorkspacePlugin';
import type { LocalWorkspaceConfig } from '../../../store/slices/localWorkspaceSlice';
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
    setConfigModalOpen,
  } = useLocalWorkspacePlugin();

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

  const detectedRepoCount = Object.keys(localWorkspace.repoPathMap).length;
  const effectiveDirCount = mergeDirsWithManualInput(draft.dirs, manualRootInput).length;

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
      maxWidth="max-w-xl"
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
            className="flex items-center gap-2 rounded-md border border-danger/30 bg-danger-tint/40 px-3 py-2 text-caption text-danger"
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
                if (event.key === 'Enter') {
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
                            className="inline-flex h-5 items-center rounded-xs bg-danger-tint px-1.5 text-[11px] font-medium text-danger"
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
                        <Trash2 className="size-3.5 text-danger" aria-hidden="true" />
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
      </div>
    </Modal>
  );
};

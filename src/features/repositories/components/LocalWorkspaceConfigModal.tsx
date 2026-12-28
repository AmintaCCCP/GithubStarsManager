import React, { useEffect, useState } from 'react';
import { FolderPlus, RefreshCw, Trash2, FolderGit2 } from 'lucide-react';
import { useT } from '../../../i18n/useT';
import { useLocalWorkspacePlugin } from '../hooks/useLocalWorkspacePlugin';
import type { LocalWorkspaceConfig } from '../../../store/slices/localWorkspaceSlice';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../components/ui/dialog';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';

export const LocalWorkspaceConfigModal: React.FC = () => {
  const t = useT('repositories');
  const {
    localWorkspace,
    selectDirectory,
    saveWorkspaceConfig,
    scanWorkspace,
    setConfigModalOpen,
  } = useLocalWorkspacePlugin();

  const [draft, setDraft] = useState<LocalWorkspaceConfig>(localWorkspace.config);
  const [manualRootInput, setManualRootInput] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (localWorkspace.configModalOpen) {
      setDraft(localWorkspace.config);
      setManualRootInput('');
    }
  }, [localWorkspace.config, localWorkspace.configModalOpen]);

  const handleBrowseAndAddRoot = async () => {
    const selected = await selectDirectory();
    if (!selected) return;
    setDraft((prev) => ({
      ...prev,
      dirs: prev.dirs.includes(selected) ? prev.dirs : [...prev.dirs, selected],
    }));
  };

  const handleAddManualRoot = () => {
    const trimmed = manualRootInput.trim();
    if (!trimmed) return;
    setDraft((prev) => ({
      ...prev,
      dirs: prev.dirs.includes(trimmed) ? prev.dirs : [...prev.dirs, trimmed],
    }));
    setManualRootInput('');
  };

  const handleRemoveRoot = (rootToRemove: string) => {
    setDraft((prev) => ({
      ...prev,
      dirs: prev.dirs.filter((dir) => dir !== rootToRemove),
    }));
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await saveWorkspaceConfig(draft);
      setConfigModalOpen(false);
    } finally {
      setSaving(false);
    }
  };

  const detectedRepoCount = Object.keys(localWorkspace.repoPathMap).length;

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
    <Dialog open={localWorkspace.configModalOpen} onOpenChange={(open) => setConfigModalOpen(open)}>
      <DialogContent className="max-w-xl" data-testid="local-workspace-config-modal">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FolderGit2 className="size-4 text-accent-text" aria-hidden="true" />
            <span>{t('localWorkspace.modal-title')}</span>
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <p className="text-caption text-secondary">{t('localWorkspace.modal-desc')}</p>

          {/* Workspace Root Directories */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-caption font-semibold text-foreground">
                {t('localWorkspace.roots-label')}
              </label>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 gap-1.5 text-caption"
                onClick={() => void handleBrowseAndAddRoot()}
              >
                <FolderPlus className="size-3.5" aria-hidden="true" />
                <span>{t('localWorkspace.add-folder')}</span>
              </Button>
            </div>

            <div className="flex gap-1.5">
              <Input
                value={manualRootInput}
                onChange={(event) => setManualRootInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    handleAddManualRoot();
                  }
                }}
                placeholder={t('localWorkspace.manual-path-placeholder')}
                className="h-8 flex-1 text-caption"
              />
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="h-8 text-caption"
                disabled={!manualRootInput.trim()}
                onClick={handleAddManualRoot}
              >
                {t('localWorkspace.add-path-btn')}
              </Button>
            </div>

            {draft.dirs.length === 0 ? (
              <div className="rounded-md border border-dashed border-subtle bg-paper px-3 py-4 text-center text-caption text-tertiary">
                {t('localWorkspace.no-roots')}
              </div>
            ) : (
              <ul className="divide-y divide-subtle rounded-md border border-subtle bg-paper">
                {draft.dirs.map((dir) => (
                  <li
                    key={dir}
                    className="flex items-center justify-between gap-2 px-3 py-2 text-caption"
                  >
                    <span className="truncate font-mono text-foreground" title={dir}>
                      {dir}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => handleRemoveRoot(dir)}
                      aria-label={t('localWorkspace.remove-folder')}
                    >
                      <Trash2 className="size-3.5 text-danger" aria-hidden="true" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Preferred Editor & Terminal */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-caption font-medium text-foreground">
                {t('localWorkspace.preferred-editor')}
              </label>
              <select
                value={draft.defaultEditor}
                onChange={(event) =>
                  setDraft((prev) => ({ ...prev, defaultEditor: event.target.value }))
                }
                className="h-control w-full rounded-md border border-default bg-paper px-2.5 text-label text-foreground"
              >
                {editorOptions.map((editor) => (
                  <option key={editor.id} value={editor.id}>
                    {editor.name}
                    {editor.available ? '' : ` (${t('localWorkspace.not-detected')})`}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-caption font-medium text-foreground">
                {t('localWorkspace.preferred-terminal')}
              </label>
              <select
                value={draft.defaultTerminal}
                onChange={(event) =>
                  setDraft((prev) => ({ ...prev, defaultTerminal: event.target.value }))
                }
                className="h-control w-full rounded-md border border-default bg-paper px-2.5 text-label text-foreground"
              >
                {terminalOptions.map((term) => (
                  <option key={term.id} value={term.id}>
                    {term.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Scan Status */}
          <div className="flex items-center justify-between rounded-md border border-subtle bg-paper px-3 py-2 text-caption text-secondary">
            <span>{t('localWorkspace.scanned-count', { count: detectedRepoCount })}</span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 gap-1.5 text-caption"
              disabled={localWorkspace.isScanning || draft.dirs.length === 0}
              onClick={() => void scanWorkspace(draft.dirs)}
            >
              <RefreshCw
                className={`size-3.5 ${localWorkspace.isScanning ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>{t('localWorkspace.rescan-now')}</span>
            </Button>
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setConfigModalOpen(false)}>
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
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};





import { useT } from '../i18n/useT';
import { Textarea } from './ui/textarea';
import { Input } from './ui/input';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import React, { useEffect, useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Modal } from './Modal';
import type { Gist } from '../types';
import type { GistCreateInput, GistUpdateInput } from '../features/gists/hooks/useGistActions';
import { createSecureId } from '../utils/cryptoRandom';

interface EditableFile {
  id: string;
  originalFilename?: string;
  filename: string;
  content: string;
  deleted?: boolean;
}

interface GistEditorModalProps {
  gist: Gist | null;
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (input: GistCreateInput | GistUpdateInput) => Promise<void>;
}

/**
 * Generates a unique client-side identifier for an editable Gist file.
 *
 * @returns A cryptographically secure unique identifier string.
 */
const generateFileId = (): string => createSecureId();

const createEmptyFile = (): EditableFile => ({
  id: generateFileId(),
  filename: 'snippet.txt',
  content: '',
});

const serializeGistState = (
  description: string,
  isPublic: boolean,
  files: EditableFile[],
): string =>
  JSON.stringify({
    description,
    isPublic,
    files: files.map((file) => ({
      originalFilename: file.originalFilename ?? null,
      filename: file.filename,
      content: file.content,
      deleted: Boolean(file.deleted),
    })),
  });

export const GistEditorModal: React.FC<GistEditorModalProps> = ({ gist, isOpen, onClose, onSubmit }) => {
  const t = useT('gists');
  const [description, setDescription] = useState('');
  const [isPublic, setIsPublic] = useState(false);
  const [files, setFiles] = useState<EditableFile[]>([createEmptyFile()]);
  const [initialSnapshot, setInitialSnapshot] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const nextDescription = gist?.description || '';
    const nextIsPublic = gist?.public ?? false;
    const mappedFiles = Object.values(gist?.files || {}).map(file => ({
      id: generateFileId(),
      originalFilename: file.filename,
      filename: file.filename,
      content: file.content || '',
    }));
    const nextFiles = mappedFiles.length > 0 ? mappedFiles : [createEmptyFile()];
    setDescription(nextDescription);
    setIsPublic(nextIsPublic);
    setFiles(nextFiles);
    setInitialSnapshot(serializeGistState(nextDescription, nextIsPublic, nextFiles));
  }, [gist, isOpen]);

  const hasUnsavedChanges = useMemo(() => {
    if (!isOpen || !initialSnapshot) return false;
    return serializeGistState(description, isPublic, files) !== initialSnapshot;
  }, [description, files, initialSnapshot, isOpen, isPublic]);

  const handleClose = () => {
    const emptyFiles = [createEmptyFile()];
    setDescription('');
    setIsPublic(false);
    setFiles(emptyFiles);
    setInitialSnapshot('');
    onClose();
  };

  const visibleFiles = files.filter(file => !file.deleted);
  const hasDuplicateFilenames = useMemo(() => {
    const names = visibleFiles.map(file => file.filename.trim()).filter(Boolean);
    return new Set(names).size !== names.length;
  }, [visibleFiles]);
  const canSubmit = useMemo(() => {
    return (
      visibleFiles.length > 0 &&
      !hasDuplicateFilenames &&
      visibleFiles.every(file => file.filename.trim() && file.content.length > 0)
    );
  }, [visibleFiles, hasDuplicateFilenames]);

  const updateFile = (id: string, updates: Partial<EditableFile>) => {
    setFiles(prev => prev.map(file => file.id === id ? { ...file, ...updates } : file));
  };

  const removeFile = (id: string) => {
    setFiles(prev => {
      const target = prev.find(file => file.id === id);
      if (!target?.originalFilename) {
        return prev.filter(file => file.id !== id);
      }
      return prev.map(file => file.id === id ? { ...file, deleted: true } : file);
    });
  };

  const handleSubmit = async () => {
    if (!canSubmit || isSaving) return;
    setIsSaving(true);
    try {
      if (gist) {
        await onSubmit({
          description,
          files: files.map(file => ({
            filename: file.filename.trim(),
            previousFilename: file.originalFilename,
            content: file.content,
            deleted: file.deleted,
          })),
        });
      } else {
        await onSubmit({
          description,
          public: isPublic,
          files: visibleFiles.map(file => ({
            filename: file.filename.trim(),
            content: file.content,
          })),
        });
      }
      onClose();
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      hasUnsavedChanges={hasUnsavedChanges}
      title={gist ? t('gistEditorModal.edit-gist') : t('gistEditorModal.new-gist')}
      maxWidth="max-w-4xl"
    >
      {({ requestClose }) => (
      <div className="space-y-4">
        <div className="space-y-1.5">
          <label htmlFor="gist-description" className="text-label font-medium text-foreground">
            {t('gistEditorModal.description')}
          </label>
          <Input
            id="gist-description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder={t('gistEditorModal.what-is-this-gist-for')}
          />
        </div>

        {!gist && (
          <div className="flex items-center gap-2.5 text-label text-secondary">
            <Checkbox id="gist-public" aria-label={t('gistEditorModal.public-gist')} checked={isPublic} onCheckedChange={(checked) => setIsPublic(checked === true)} />
            <label htmlFor="gist-public" className="cursor-pointer text-left">
              {t('gistEditorModal.public-gist')}
            </label>
          </div>
        )}

        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="text-label font-medium text-foreground">{t('gistEditorModal.files')}</div>
            {hasDuplicateFilenames && (
              <div className="text-label-sm text-destructive">
                {t('gistEditorModal.filenames-must-be-unique')}
              </div>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setFiles(prev => [...prev, createEmptyFile()])}
              className="gap-1.5"
            >
              <Plus className="size-3.5" />
              {t('gistEditorModal.add-file')}
            </Button>
          </div>

          {visibleFiles.map((file, index) => (
            <div key={file.id} className="space-y-2 rounded-lg bg-raised p-3 shadow-elev-1">
              <div className="flex items-center gap-2">
                <Input
                  id={`gist-file-name-${file.id}`}
                  aria-label={t('gistEditorModal.filename-v1', { v1: index + 1 })}
                  value={file.filename}
                  onChange={(event) => updateFile(file.id, { filename: event.target.value })}
                  className="min-w-0 flex-1 font-mono"
                  placeholder={`file-${index + 1}.txt`}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => removeFile(file.id)}
                  disabled={visibleFiles.length === 1}
                  className="text-tertiary hover:bg-destructive-tint hover:text-destructive"
                  title={t('gistEditorModal.delete-file')}
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
              <Textarea
                id={`gist-file-content-${file.id}`}
                aria-label={t('gistEditorModal.file-content-v1', { v1: index + 1 })}
                value={file.content}
                onChange={(event) => updateFile(file.id, { content: event.target.value })}
                rows={8}
                className="w-full resize-y font-mono text-mono-ui"
                placeholder={t('gistEditorModal.enter-file-content')}
              />
            </div>
          ))}
        </div>

        <div className="flex justify-end gap-2 border-t border-subtle pt-3">
          <Button
            type="button"
            variant="outline"
            onClick={requestClose}
          >
            {t('gistEditorModal.cancel')}
          </Button>
          <Button
            type="button"
            variant="primary"
            onClick={handleSubmit}
            disabled={!canSubmit || isSaving}
          >
            {isSaving ? t('gistEditorModal.saving') : t('gistEditorModal.save')}
          </Button>
        </div>
      </div>
      )}
    </Modal>
  );
};

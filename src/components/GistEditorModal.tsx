



import { useT } from '../i18n/useT';
import { Alert, AlertDescription, AlertTitle } from './ui/alert';
import { Textarea } from './ui/textarea';
import { Input } from './ui/input';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Plus, Trash2 } from 'lucide-react';
import { Modal } from './Modal';
import type { Gist } from '../types';
import type { GistCreateInput, GistSubmitResult, GistUpdateInput } from '../features/gists/hooks/useGistActions';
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
  onSubmit: (input: GistCreateInput | GistUpdateInput) => Promise<GistSubmitResult>;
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
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [hasAttemptedSubmit, setHasAttemptedSubmit] = useState(false);
  const [touchedFields, setTouchedFields] = useState<Set<string>>(() => new Set());
  const fieldRefs = useRef<Map<string, HTMLInputElement | HTMLTextAreaElement>>(new Map());
  const isOpenRef = useRef(isOpen);
  const mountedRef = useRef(true);

  useEffect(() => {
    isOpenRef.current = isOpen;
  }, [isOpen]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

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
    setSubmitError(null);
    setHasAttemptedSubmit(false);
    setTouchedFields(new Set());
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
    setSubmitError(null);
    setHasAttemptedSubmit(false);
    setTouchedFields(new Set());
    onClose();
  };

  const visibleFiles = useMemo(() => files.filter(file => !file.deleted), [files]);

  const duplicateFilenames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const file of visibleFiles) {
      const trimmed = file.filename.trim();
      if (!trimmed) continue;
      counts.set(trimmed, (counts.get(trimmed) ?? 0) + 1);
    }
    const duplicates = new Set<string>();
    for (const [name, count] of counts) {
      if (count > 1) duplicates.add(name);
    }
    return duplicates;
  }, [visibleFiles]);

  const hasDuplicateFilenames = duplicateFilenames.size > 0;

  const markTouched = (fieldKey: string) => {
    setTouchedFields(prev => {
      if (prev.has(fieldKey)) return prev;
      const next = new Set(prev);
      next.add(fieldKey);
      return next;
    });
  };

  const setFieldRef = (fieldKey: string) => (node: HTMLInputElement | HTMLTextAreaElement | null) => {
    if (node) {
      fieldRefs.current.set(fieldKey, node);
    } else {
      fieldRefs.current.delete(fieldKey);
    }
  };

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

  const findFirstInvalidFieldKey = (): string | null => {
    for (const file of visibleFiles) {
      const trimmedFilename = file.filename.trim();
      if (!trimmedFilename || duplicateFilenames.has(trimmedFilename)) {
        return `filename:${file.id}`;
      }
      if (file.content.length === 0) {
        return `content:${file.id}`;
      }
    }
    return null;
  };

  const handleSubmit = async () => {
    if (isSaving || visibleFiles.length === 0) return;

    // Dismiss a stale server error as soon as a new attempt starts, even if
    // client-side validation prevents this attempt from reaching onSubmit.
    setSubmitError(null);
    setHasAttemptedSubmit(true);
    const firstInvalidFieldKey = findFirstInvalidFieldKey();
    if (firstInvalidFieldKey) {
      fieldRefs.current.get(firstInvalidFieldKey)?.focus();
      return;
    }

    setIsSaving(true);
    try {
      const result = gist
        ? await onSubmit({
          description,
          files: files.map(file => ({
            filename: file.filename.trim(),
            previousFilename: file.originalFilename,
            content: file.content,
            deleted: file.deleted,
          })),
        })
        : await onSubmit({
          description,
          public: isPublic,
          files: visibleFiles.map(file => ({
            filename: file.filename.trim(),
            content: file.content,
          })),
        });

      if (!mountedRef.current || !isOpenRef.current) return;

      if (result?.ok) {
        handleClose();
      } else {
        setSubmitError(result?.error || t('useGistActions.unknown-error'));
      }
    } catch (error) {
      if (!mountedRef.current || !isOpenRef.current) return;
      setSubmitError(
        error instanceof Error && error.message
          ? error.message
          : t('useGistActions.unknown-error'),
      );
    } finally {
      if (mountedRef.current) {
        setIsSaving(false);
      }
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      closeDisabled={isSaving}
      hasUnsavedChanges={hasUnsavedChanges}
      title={gist ? t('gistEditorModal.edit-gist') : t('gistEditorModal.new-gist')}
      maxWidth="max-w-4xl"
    >
      {({ requestClose }) => (
      <div className="space-y-4">
        {submitError && (
          <Alert variant="destructive">
            <AlertCircle className="size-4" aria-hidden="true" />
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <AlertTitle>
                  {gist ? t('gistEditorModal.failed-to-update-gist') : t('gistEditorModal.failed-to-create-gist')}
                </AlertTitle>
                <AlertDescription className="text-label-sm text-secondary break-words">
                  {submitError}
                </AlertDescription>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleSubmit}
                disabled={isSaving}
                className="shrink-0 border border-destructive/40 text-destructive hover:bg-destructive-tint hover:text-destructive"
              >
                {t('gistEditorModal.retry')}
              </Button>
            </div>
          </Alert>
        )}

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
              <div id="gist-duplicate-filename-error" className="text-label-sm text-destructive">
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

          {visibleFiles.map((file, index) => {
            const filenameKey = `filename:${file.id}`;
            const contentKey = `content:${file.id}`;
            const trimmedFilename = file.filename.trim();
            const isFilenameEmpty = trimmedFilename.length === 0;
            const isDuplicateFilename = trimmedFilename.length > 0 && duplicateFilenames.has(trimmedFilename);
            const showFilenameEmptyError = (hasAttemptedSubmit || touchedFields.has(filenameKey)) && isFilenameEmpty;
            const isFilenameInvalid = showFilenameEmptyError || isDuplicateFilename;
            const isContentEmpty = file.content.length === 0;
            const showContentEmptyError = (hasAttemptedSubmit || touchedFields.has(contentKey)) && isContentEmpty;

            const filenameErrorId = `gist-file-name-error-${file.id}`;
            const contentErrorId = `gist-file-content-error-${file.id}`;
            const filenameDescribedBy = [
              showFilenameEmptyError ? filenameErrorId : null,
              isDuplicateFilename ? 'gist-duplicate-filename-error' : null,
            ].filter(Boolean).join(' ') || undefined;

            return (
              <div key={file.id} className="space-y-2 rounded-lg bg-raised p-3 shadow-elev-1">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Input
                      ref={setFieldRef(filenameKey)}
                      id={`gist-file-name-${file.id}`}
                      aria-label={t('gistEditorModal.filename-v1', { v1: index + 1 })}
                      aria-invalid={isFilenameInvalid || undefined}
                      aria-describedby={filenameDescribedBy}
                      value={file.filename}
                      onChange={(event) => {
                        markTouched(filenameKey);
                        updateFile(file.id, { filename: event.target.value });
                      }}
                      onBlur={() => markTouched(filenameKey)}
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
                  {showFilenameEmptyError && (
                    <p id={filenameErrorId} className="text-label-sm text-destructive">
                      {t('gistEditorModal.filename-required')}
                    </p>
                  )}
                </div>

                <div className="space-y-1">
                  <Textarea
                    ref={setFieldRef(contentKey)}
                    id={`gist-file-content-${file.id}`}
                    aria-label={t('gistEditorModal.file-content-v1', { v1: index + 1 })}
                    aria-invalid={showContentEmptyError || undefined}
                    aria-describedby={showContentEmptyError ? contentErrorId : undefined}
                    value={file.content}
                    onChange={(event) => {
                      markTouched(contentKey);
                      updateFile(file.id, { content: event.target.value });
                    }}
                    onBlur={() => markTouched(contentKey)}
                    rows={8}
                    className="w-full resize-y font-mono text-mono-ui"
                    placeholder={t('gistEditorModal.enter-file-content')}
                  />
                  {showContentEmptyError && (
                    <p id={contentErrorId} className="text-label-sm text-destructive">
                      {t('gistEditorModal.file-content-required')}
                    </p>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <div className="flex justify-end gap-2 border-t border-subtle pt-3">
          <Button
            type="button"
            variant="outline"
            onClick={requestClose}
            disabled={isSaving}
          >
            {t('gistEditorModal.cancel')}
          </Button>
          <Button
            type="button"
            variant="primary"
            onClick={handleSubmit}
            disabled={isSaving}
          >
            {isSaving ? t('gistEditorModal.saving') : t('gistEditorModal.save')}
          </Button>
        </div>
      </div>
      )}
    </Modal>
  );
};

import { useT } from '../i18n/useT';
import { Alert, AlertDescription, AlertTitle } from './ui/alert';
import { Textarea } from './ui/textarea';
import { Input } from './ui/input';
import { Button } from './ui/button';
import { IconTooltipButton } from './ui/icon-tooltip';
import { Checkbox } from './ui/checkbox';
import { DocumentSkeleton } from './ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { ScrollableRegion } from './ui/scrollable-region';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CircleAlert,
  CircleCheck,
  Cloud,
  Folder,
  HardDrive,
  LoaderCircle,
  Plus,
  RefreshCw,
  Sparkles,
  Square,
  Trash2,
  TriangleAlert,
  X,
} from 'lucide-react';
import { Modal } from './Modal';
import { AISetupIndicatorDot, AISetupPopover } from './AISetupPopover';
import type { Gist, GistFile, GistFolder, GistStorageScope } from '../types';
import type { GistSubmitInput, GistSubmitResult } from '../features/gists/hooks/useGistActions';
import { isLocalGist } from '../utils/gistUtils';
import { flattenFolderTreeOptions } from '../utils/gistFolderUtils';
import { computeLineDiff } from '../utils/gistDiff';
import { createSecureId } from '../utils/cryptoRandom';
import { isAbortError, useUserFacingError } from '../utils/userFacingError';
import { useAIConfigStatus } from '../hooks/useAIConfigStatus';
import { MAX_TEMPLATE_CONTENT_LENGTH } from '../features/gists/application/gistTemplate';
import {
  extractCodeBlockFromAIResponse,
  useGistInlineAI,
} from '../features/gists/hooks/useGistInlineAI';

const UNCATEGORIZED_FOLDER_VALUE = '__uncategorized__';

/** Safe in-browser edit size limit (2 MB) to avoid freezing the editor on huge truncated files. */
export const MAX_EDITABLE_GIST_FILE_BYTES = 2 * 1024 * 1024;

interface EditableFile {
  id: string;
  originalFilename?: string;
  originalContent?: string;
  filename: string;
  content: string;
  deleted?: boolean;
  rawUrl?: string;
  size?: number;
  lockedReason?: 'fetch_failed' | 'too_large';
  lockedError?: string;
  isRetryingRaw?: boolean;
}

export interface GistEditorModalProps {
  gist: Gist | null;
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (input: GistSubmitInput) => Promise<GistSubmitResult>;
  loadGistDetail?: (gist: Gist, signal: AbortSignal) => Promise<Gist>;
  fetchGistFileRaw?: (rawUrl: string, signal: AbortSignal) => Promise<string>;
  folders?: GistFolder[];
  initialFolderId?: string | null;
  defaultStorageScope?: GistStorageScope;
  hasGitHubToken?: boolean;
}

const generateFileId = (): string => createSecureId();

const createEmptyFile = (): EditableFile => ({
  id: generateFileId(),
  filename: 'snippet.txt',
  content: '',
});

const formatFileSizeLabel = (bytes?: number): string => {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${bytes} B`;
};

const serializeGistState = (
  description: string,
  isPublic: boolean,
  storageScope: GistStorageScope,
  folderId: string | null,
  files: EditableFile[],
): string =>
  JSON.stringify({
    description,
    isPublic,
    storageScope,
    folderId,
    files: files.map((file) => ({
      originalFilename: file.originalFilename ?? null,
      filename: file.filename,
      content: file.content,
      deleted: Boolean(file.deleted),
      lockedReason: file.lockedReason ?? null,
    })),
  });

const patchInitialSnapshotFile = (
  snapshot: string,
  target: Pick<EditableFile, 'originalFilename' | 'filename'>,
  patch: { content?: string; lockedReason?: EditableFile['lockedReason'] | null },
): string => {
  if (!snapshot) return snapshot;
  try {
    const parsed = JSON.parse(snapshot) as {
      description: string;
      isPublic: boolean;
      files: Array<{
        originalFilename: string | null;
        filename: string;
        content: string;
        deleted: boolean;
        lockedReason: string | null;
      }>;
    };
    const fileIndex = parsed.files.findIndex((item) =>
      target.originalFilename
        ? item.originalFilename === target.originalFilename
        : item.filename === target.filename,
    );
    if (fileIndex === -1) return snapshot;
    const nextFiles = parsed.files.map((item, idx) =>
      idx === fileIndex
        ? {
            ...item,
            ...(patch.content !== undefined ? { content: patch.content } : {}),
            ...(patch.lockedReason !== undefined ? { lockedReason: patch.lockedReason } : {}),
          }
        : item,
    );
    return JSON.stringify({ ...parsed, files: nextFiles });
  } catch {
    return snapshot;
  }
};

function mapGistFileToEditable(file: GistFile): EditableFile {
  const content = file.content ?? '';
  return {
    id: generateFileId(),
    originalFilename: file.filename,
    originalContent: file.content,
    filename: file.filename,
    content,
    rawUrl: file.raw_url,
    size: file.size,
  };
}

export const GistEditorModal: React.FC<GistEditorModalProps> = ({
  gist,
  isOpen,
  onClose,
  onSubmit,
  loadGistDetail,
  fetchGistFileRaw,
  folders = [],
  initialFolderId = null,
  defaultStorageScope = 'github',
  hasGitHubToken = true,
}) => {
  const t = useT('gists');
  const resolveError = useUserFacingError();
  const [description, setDescription] = useState('');
  const [isPublic, setIsPublic] = useState(false);
  const [storageScope, setStorageScope] = useState<GistStorageScope>(
    !hasGitHubToken ? 'local' : defaultStorageScope,
  );
  const [folderId, setFolderId] = useState<string | null>(initialFolderId);
  const [aiRewriteFileId, setAiRewriteFileId] = useState<string | null>(null);
  const [aiCustomPrompt, setAiCustomPrompt] = useState('');
  const [aiConvertLang, setAiConvertLang] = useState('TypeScript');
  const aiConfigStatus = useAIConfigStatus();
  const [files, setFiles] = useState<EditableFile[]>([createEmptyFile()]);
  const folderOptions = useMemo(() => flattenFolderTreeOptions(folders), [folders]);
  const [initialSnapshot, setInitialSnapshot] = useState('');
  const [isHydrating, setIsHydrating] = useState(false);
  const [hydrateError, setHydrateError] = useState<string | null>(null);
  const [isHydratedFromRemote, setIsHydratedFromRemote] = useState(false);
  const [hydrateRetryTick, setHydrateRetryTick] = useState(0);
  const [isSaving, setIsSaving] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [hasAttemptedSubmit, setHasAttemptedSubmit] = useState(false);
  const [touchedFields, setTouchedFields] = useState<Set<string>>(() => new Set());
  const fieldRefs = useRef<Map<string, HTMLInputElement | HTMLTextAreaElement>>(new Map());
  const isOpenRef = useRef(isOpen);
  const mountedRef = useRef(true);
  const hydrateRequestSeqRef = useRef(0);
  const hydrateAbortControllerRef = useRef<AbortController | null>(null);
  const retryAbortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const loadGistDetailRef = useRef(loadGistDetail);
  const fetchGistFileRawRef = useRef(fetchGistFileRaw);
  const resolveErrorRef = useRef(resolveError);

  const abortRetryControllers = useCallback(() => {
    for (const retryController of retryAbortControllersRef.current.values()) {
      retryController.abort();
    }
    retryAbortControllersRef.current.clear();
  }, []);

  useEffect(() => {
    isOpenRef.current = isOpen;
  }, [isOpen]);

  useEffect(() => {
    loadGistDetailRef.current = loadGistDetail;
    fetchGistFileRawRef.current = fetchGistFileRaw;
    resolveErrorRef.current = resolveError;
  }, [fetchGistFileRaw, loadGistDetail, resolveError]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      hydrateAbortControllerRef.current?.abort();
      hydrateAbortControllerRef.current = null;
      abortRetryControllers();
    };
  }, [abortRetryControllers]);

  const hydrateFilesFromGist = useCallback(
    async (sourceGist: Gist, signal: AbortSignal): Promise<EditableFile[]> => {
      const rawFiles = Object.values(sourceGist.files || {});
      if (rawFiles.length === 0) {
        return [createEmptyFile()];
      }

      const fetchRaw = fetchGistFileRawRef.current;
      return Promise.all(
        rawFiles.map(async (file): Promise<EditableFile> => {
          const base = mapGistFileToEditable(file);
          const needsRaw = Boolean(file.truncated || file.content === undefined);
          if (!needsRaw) {
            return base;
          }

          if (file.size && file.size > MAX_EDITABLE_GIST_FILE_BYTES) {
            return {
              ...base,
              content: '',
              originalContent: undefined,
              lockedReason: 'too_large',
            };
          }

          if (!file.raw_url || !fetchRaw) {
            return {
              ...base,
              content: '',
              originalContent: undefined,
              lockedReason: 'fetch_failed',
            };
          }

          try {
            const text = await fetchRaw(file.raw_url, signal);
            if (signal.aborted) return base;
            if (new Blob([text]).size > MAX_EDITABLE_GIST_FILE_BYTES) {
              return {
                ...base,
                content: '',
                originalContent: undefined,
                lockedReason: 'too_large',
              };
            }
            return {
              ...base,
              content: text,
              originalContent: text,
              lockedReason: undefined,
              lockedError: undefined,
            };
          } catch (err) {
            if (signal.aborted || isAbortError(err)) {
              throw err;
            }
            return {
              ...base,
              content: '',
              originalContent: undefined,
              lockedReason: 'fetch_failed',
              lockedError: resolveErrorRef.current(err, {
                fallback: t('gistDetailModal.load-failed'),
              }),
            };
          }
        }),
      );
    },
    [t],
  );

  useEffect(() => {
    abortRetryControllers();
    if (!isOpen) {
      hydrateAbortControllerRef.current?.abort();
      hydrateAbortControllerRef.current = null;
      hydrateRequestSeqRef.current += 1;
      setIsHydrating(false);
      setHydrateError(null);
      setIsHydratedFromRemote(false);
      return;
    }

    setSubmitError(null);
    setHasAttemptedSubmit(false);
    setTouchedFields(new Set());

    // Create mode: no hydration required.
    if (!gist) {
      const nextFiles = [createEmptyFile()];
      const nextScope: GistStorageScope = !hasGitHubToken ? 'local' : defaultStorageScope;
      const nextFolderId = initialFolderId ?? null;
      setDescription('');
      setIsPublic(false);
      setStorageScope(nextScope);
      setFolderId(nextFolderId);
      setFiles(nextFiles);
      setInitialSnapshot(serializeGistState('', false, nextScope, nextFolderId, nextFiles));
      setIsHydrating(false);
      setHydrateError(null);
      setIsHydratedFromRemote(false);
      return;
    }

    const detailLoader = loadGistDetailRef.current;
    const rawValues = Object.values(gist.files || {});
    const hasIncompleteFile = rawValues.some((file) =>
      Boolean(file.truncated || file.content === undefined),
    );
    const editingLocal = isLocalGist(gist);
    const editingScope: GistStorageScope = editingLocal ? 'local' : 'github';
    const editingFolderId = initialFolderId ?? gist.folderId ?? null;

    // Local snippet or isolated component usage without a detail loader and with complete files: initialize immediately.
    if (editingLocal || (!detailLoader && !hasIncompleteFile)) {
      const nextDescription = gist.description || '';
      const nextIsPublic = gist.public ?? false;
      const mappedFiles = rawValues.map(mapGistFileToEditable);
      const nextFiles = mappedFiles.length > 0 ? mappedFiles : [createEmptyFile()];
      setDescription(nextDescription);
      setIsPublic(nextIsPublic);
      setStorageScope(editingScope);
      setFolderId(editingFolderId);
      setFiles(nextFiles);
      setInitialSnapshot(
        serializeGistState(nextDescription, nextIsPublic, editingScope, editingFolderId, nextFiles),
      );
      setIsHydrating(false);
      setHydrateError(null);
      setIsHydratedFromRemote(false);
      return;
    }

    hydrateAbortControllerRef.current?.abort();
    const controller = new AbortController();
    hydrateAbortControllerRef.current = controller;
    const requestSeq = ++hydrateRequestSeqRef.current;

    setIsHydrating(true);
    setHydrateError(null);
    setIsHydratedFromRemote(false);
    setInitialSnapshot('');

    const runHydration = async () => {
      try {
        const detailedGist = detailLoader ? await detailLoader(gist, controller.signal) : gist;
        if (
          controller.signal.aborted ||
          requestSeq !== hydrateRequestSeqRef.current ||
          !mountedRef.current
        ) {
          return;
        }
        const hydratedFiles = await hydrateFilesFromGist(detailedGist, controller.signal);
        if (
          controller.signal.aborted ||
          requestSeq !== hydrateRequestSeqRef.current ||
          !mountedRef.current
        ) {
          return;
        }
        const nextDescription = detailedGist.description || '';
        const nextIsPublic = detailedGist.public ?? false;
        setDescription(nextDescription);
        setIsPublic(nextIsPublic);
        setStorageScope(editingScope);
        setFolderId(editingFolderId);
        setFiles(hydratedFiles);
        setInitialSnapshot(
          serializeGistState(
            nextDescription,
            nextIsPublic,
            editingScope,
            editingFolderId,
            hydratedFiles,
          ),
        );
        setIsHydratedFromRemote(Boolean(detailLoader));
        setIsHydrating(false);
      } catch (err) {
        if (
          controller.signal.aborted ||
          isAbortError(err) ||
          requestSeq !== hydrateRequestSeqRef.current ||
          !mountedRef.current
        ) {
          return;
        }
        setHydrateError(
          resolveErrorRef.current(err, { fallback: t('gistEditorModal.failed-to-load-gist') }),
        );
        setIsHydrating(false);
      }
    };

    void runHydration();

    return () => {
      controller.abort();
      abortRetryControllers();
    };
  }, [
    abortRetryControllers,
    defaultStorageScope,
    gist,
    hasGitHubToken,
    hydrateFilesFromGist,
    hydrateRetryTick,
    initialFolderId,
    isOpen,
    t,
  ]);

  const hasUnsavedChanges = useMemo(() => {
    if (!isOpen || !initialSnapshot || isHydrating || Boolean(hydrateError)) return false;
    return (
      serializeGistState(description, isPublic, storageScope, folderId, files) !== initialSnapshot
    );
  }, [
    description,
    files,
    folderId,
    hydrateError,
    initialSnapshot,
    isHydrating,
    isOpen,
    isPublic,
    storageScope,
  ]);

  const handleClose = () => {
    hydrateAbortControllerRef.current?.abort();
    hydrateAbortControllerRef.current = null;
    abortRetryControllers();
    hydrateRequestSeqRef.current += 1;
    const emptyFiles = [createEmptyFile()];
    setDescription('');
    setIsPublic(false);
    setStorageScope(!hasGitHubToken ? 'local' : defaultStorageScope);
    setFolderId(null);
    setFiles(emptyFiles);
    setInitialSnapshot('');
    setIsHydrating(false);
    setHydrateError(null);
    setIsHydratedFromRemote(false);
    setSubmitError(null);
    setHasAttemptedSubmit(false);
    setTouchedFields(new Set());
    onClose();
  };

  const visibleFiles = useMemo(() => files.filter((file) => !file.deleted), [files]);
  const aiRewriteFile = useMemo(
    () => (aiRewriteFileId ? (visibleFiles.find((f) => f.id === aiRewriteFileId) ?? null) : null),
    [aiRewriteFileId, visibleFiles],
  );
  const editorInlineAI = useGistInlineAI({
    fileKey: aiRewriteFile ? `${gist?.id ?? 'new'}:${aiRewriteFile.id}` : null,
    filename: aiRewriteFile?.filename ?? '',
    content: aiRewriteFile?.content ?? '',
    gistDescription: description,
    rewriteOnly: true,
  });

  useEffect(() => {
    if (!isOpen) {
      setAiRewriteFileId(null);
      setAiCustomPrompt('');
    }
  }, [isOpen]);

  const proposedRewriteCode = useMemo(() => {
    const raw = editorInlineAI.latestAssistantMessage?.content ?? '';
    return extractCodeBlockFromAIResponse(raw, true);
  }, [editorInlineAI.latestAssistantMessage?.content]);

  const rewriteDiff = useMemo(() => {
    if (!aiRewriteFile || proposedRewriteCode === null) return null;
    return computeLineDiff(aiRewriteFile.content, proposedRewriteCode);
  }, [aiRewriteFile, proposedRewriteCode]);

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
    setTouchedFields((prev) => {
      if (prev.has(fieldKey)) return prev;
      const next = new Set(prev);
      next.add(fieldKey);
      return next;
    });
  };

  const setFieldRef =
    (fieldKey: string) => (node: HTMLInputElement | HTMLTextAreaElement | null) => {
      if (node) {
        fieldRefs.current.set(fieldKey, node);
      } else {
        fieldRefs.current.delete(fieldKey);
      }
    };

  const updateFile = (id: string, updates: Partial<EditableFile>) => {
    setFiles((prev) => prev.map((file) => (file.id === id ? { ...file, ...updates } : file)));
  };

  const retryLockedFile = async (file: EditableFile) => {
    const fetchRaw = fetchGistFileRawRef.current;
    if (!file.rawUrl || !fetchRaw || file.isRetryingRaw) return;
    if (file.size && file.size > MAX_EDITABLE_GIST_FILE_BYTES) return;

    retryAbortControllersRef.current.get(file.id)?.abort();
    const controller = new AbortController();
    retryAbortControllersRef.current.set(file.id, controller);
    updateFile(file.id, { isRetryingRaw: true });
    try {
      const text = await fetchRaw(file.rawUrl, controller.signal);
      if (
        !mountedRef.current ||
        !isOpenRef.current ||
        controller.signal.aborted ||
        retryAbortControllersRef.current.get(file.id) !== controller
      ) {
        return;
      }
      if (new Blob([text]).size > MAX_EDITABLE_GIST_FILE_BYTES) {
        updateFile(file.id, {
          isRetryingRaw: false,
          lockedReason: 'too_large',
          lockedError: undefined,
        });
        setInitialSnapshot((prev) =>
          patchInitialSnapshotFile(prev, file, { lockedReason: 'too_large' }),
        );
        return;
      }
      setFiles((prev) =>
        prev.map((item) =>
          item.id === file.id
            ? {
                ...item,
                content: text,
                originalContent: text,
                lockedReason: undefined,
                lockedError: undefined,
                isRetryingRaw: false,
              }
            : item,
        ),
      );
      setInitialSnapshot((prev) =>
        patchInitialSnapshotFile(prev, file, { content: text, lockedReason: null }),
      );
    } catch (err) {
      if (
        !mountedRef.current ||
        !isOpenRef.current ||
        controller.signal.aborted ||
        retryAbortControllersRef.current.get(file.id) !== controller ||
        isAbortError(err)
      ) {
        return;
      }
      updateFile(file.id, {
        isRetryingRaw: false,
        lockedReason: 'fetch_failed',
        lockedError: resolveErrorRef.current(err, { fallback: t('gistDetailModal.load-failed') }),
      });
    } finally {
      if (retryAbortControllersRef.current.get(file.id) === controller) {
        retryAbortControllersRef.current.delete(file.id);
      }
    }
  };

  const removeFile = (id: string) => {
    setFiles((prev) => {
      const target = prev.find((file) => file.id === id);
      if (!target || target.lockedReason) return prev;
      if (!target.originalFilename) {
        return prev.filter((file) => file.id !== id);
      }
      return prev.map((file) => (file.id === id ? { ...file, deleted: true } : file));
    });
  };

  const findFirstInvalidFieldKey = (): string | null => {
    for (const file of visibleFiles) {
      if (file.lockedReason) continue;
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

  const canSave = !isSaving && !isHydrating && !hydrateError;

  const handleSubmit = async () => {
    if (!canSave || visibleFiles.length === 0) return;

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
      const folderPayload =
        folderId !== (initialFolderId ?? gist?.folderId ?? null) ? { folderId } : {};
      const result = gist
        ? await onSubmit({
            description,
            ...folderPayload,
            files: files
              .filter((file) => !file.lockedReason)
              .map((file) => {
                const trimmedFilename = file.filename.trim();
                const isExisting = Boolean(file.originalFilename);
                const isRenamed = Boolean(
                  file.originalFilename && file.originalFilename !== trimmedFilename,
                );
                const isUnchanged =
                  isExisting &&
                  !file.deleted &&
                  !isRenamed &&
                  file.originalContent !== undefined &&
                  file.content === file.originalContent;
                return {
                  filename: trimmedFilename,
                  previousFilename: file.originalFilename,
                  content: file.content,
                  deleted: file.deleted,
                  unchanged: isUnchanged || undefined,
                };
              })
              .filter((file) => !file.unchanged),
          })
        : await onSubmit({
            description,
            public: storageScope === 'local' ? false : isPublic,
            ...(storageScope === 'local' ? { storageScope: 'local' as const } : {}),
            ...(folderId ? { folderId } : {}),
            files: visibleFiles.map((file) => ({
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
        error instanceof Error && error.message ? error.message : t('useGistActions.unknown-error'),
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
      scrollable
      footer={({ requestClose }) => (
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={requestClose} disabled={isSaving}>
            {t('gistEditorModal.cancel')}
          </Button>
          <Button type="button" variant="primary" onClick={handleSubmit} disabled={!canSave}>
            {isSaving ? t('gistEditorModal.saving') : t('gistEditorModal.save')}
          </Button>
        </div>
      )}
    >
      {isHydrating ? (
        <div className="rounded-md border border-subtle bg-sunken px-6 py-5">
          <DocumentSkeleton label={t('gistEditorModal.loading-gist-content')} />
        </div>
      ) : hydrateError ? (
        <Alert variant="destructive">
          <CircleAlert className="size-4" aria-hidden="true" />
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <AlertTitle>{t('gistEditorModal.failed-to-load-gist')}</AlertTitle>
              <AlertDescription className="text-label-sm text-secondary wrap-break-word">
                {hydrateError}
              </AlertDescription>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setHydrateRetryTick((tick) => tick + 1)}
              className="shrink-0 gap-1.5 border border-destructive/40 text-destructive hover:bg-destructive-tint hover:text-destructive"
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
              {t('gistEditorModal.retry')}
            </Button>
          </div>
        </Alert>
      ) : (
        <div className="space-y-4">
          {gist && isHydratedFromRemote && (
            <div className="flex items-center gap-2 rounded-lg border border-subtle bg-sunken px-3 py-2 text-label-sm text-secondary">
              <CircleCheck className="size-4 shrink-0 text-accent-text" aria-hidden="true" />
              <span>{t('gistEditorModal.synced-latest-notice')}</span>
            </div>
          )}

          {submitError && (
            <Alert variant="destructive">
              <CircleAlert className="size-4" aria-hidden="true" />
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <AlertTitle>
                    {gist
                      ? t('gistEditorModal.failed-to-update-gist')
                      : t('gistEditorModal.failed-to-create-gist')}
                  </AlertTitle>
                  <AlertDescription className="text-label-sm text-secondary wrap-break-word">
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
            <div className="space-y-2.5">
              <div className="space-y-1.5">
                <span className="text-label font-medium text-foreground">
                  {t('gistEditorModal.storage-location')}
                </span>
                <div
                  role="radiogroup"
                  aria-label={t('gistEditorModal.storage-location')}
                  className="inline-flex w-full items-center gap-1 rounded-lg border border-subtle bg-sunken p-1"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={storageScope === 'local'}
                    onClick={() => setStorageScope('local')}
                    className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-label-sm font-medium transition-colors ${
                      storageScope === 'local'
                        ? 'bg-emerald-500/15 text-emerald-700 shadow-elev-0 dark:text-emerald-400'
                        : 'text-secondary hover:text-foreground'
                    }`}
                  >
                    <HardDrive className="size-3.5" aria-hidden="true" />
                    {t('gistEditorModal.scope-local')}
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={storageScope === 'github'}
                    disabled={!hasGitHubToken}
                    onClick={() => setStorageScope('github')}
                    className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-label-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                      storageScope === 'github'
                        ? 'bg-raised text-foreground shadow-elev-0'
                        : 'text-secondary hover:text-foreground'
                    }`}
                  >
                    <Cloud className="size-3.5" aria-hidden="true" />
                    {t('gistEditorModal.scope-github')}
                  </button>
                </div>
              </div>
              {storageScope === 'local' ? (
                <p className="text-caption text-tertiary">
                  {t('gistEditorModal.local-offline-hint')}
                </p>
              ) : (
                <div className="flex items-center gap-2.5 text-label text-secondary">
                  <Checkbox
                    id="gist-public"
                    aria-label={t('gistEditorModal.public-gist')}
                    checked={isPublic}
                    onCheckedChange={(checked) => setIsPublic(checked === true)}
                  />
                  <label htmlFor="gist-public" className="cursor-pointer text-left">
                    {t('gistEditorModal.public-gist')}
                  </label>
                </div>
              )}
            </div>
          )}

          {folderOptions.length > 0 && (
            <div className="space-y-1.5">
              <label
                htmlFor="gist-folder-select"
                className="inline-flex items-center gap-1.5 text-label font-medium text-foreground"
              >
                <Folder className="size-3.5 text-tertiary" aria-hidden="true" />
                {t('gistFolders.folder-label')}
              </label>
              <Select
                value={folderId ?? UNCATEGORIZED_FOLDER_VALUE}
                onValueChange={(value) =>
                  setFolderId(value === UNCATEGORIZED_FOLDER_VALUE ? null : value)
                }
              >
                <SelectTrigger
                  id="gist-folder-select"
                  aria-label={t('gistFolders.folder-label')}
                  className="h-control w-full bg-sunken px-3 text-label"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={UNCATEGORIZED_FOLDER_VALUE}>
                    {t('gistFolders.uncategorized')}
                  </SelectItem>
                  {folderOptions.map((option) => (
                    <SelectItem key={option.id} value={option.id}>
                      {'\u00A0\u00A0'.repeat(option.depth)}
                      {option.depth > 0 ? '└ ' : ''}
                      {option.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-label font-medium text-foreground">
                {t('gistEditorModal.files')}
              </div>
              {hasDuplicateFilenames && (
                <div id="gist-duplicate-filename-error" className="text-label-sm text-destructive">
                  {t('gistEditorModal.filenames-must-be-unique')}
                </div>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setFiles((prev) => [...prev, createEmptyFile()])}
                className="gap-1.5"
              >
                <Plus className="size-3.5" />
                {t('gistEditorModal.add-file')}
              </Button>
            </div>

            {visibleFiles.map((file, index) => {
              const filenameKey = `filename:${file.id}`;
              const contentKey = `content:${file.id}`;
              const isLocked = Boolean(file.lockedReason);
              const trimmedFilename = file.filename.trim();
              const isFilenameEmpty = !isLocked && trimmedFilename.length === 0;
              const isDuplicateFilename =
                !isLocked && trimmedFilename.length > 0 && duplicateFilenames.has(trimmedFilename);
              const showFilenameEmptyError =
                (hasAttemptedSubmit || touchedFields.has(filenameKey)) && isFilenameEmpty;
              const isFilenameInvalid = showFilenameEmptyError || isDuplicateFilename;
              const isContentEmpty = !isLocked && file.content.length === 0;
              const showContentEmptyError =
                (hasAttemptedSubmit || touchedFields.has(contentKey)) && isContentEmpty;

              const filenameErrorId = `gist-file-name-error-${file.id}`;
              const contentErrorId = `gist-file-content-error-${file.id}`;
              const filenameDescribedBy =
                [
                  showFilenameEmptyError ? filenameErrorId : null,
                  isDuplicateFilename ? 'gist-duplicate-filename-error' : null,
                ]
                  .filter(Boolean)
                  .join(' ') || undefined;

              if (isLocked) {
                const sizeLabel = formatFileSizeLabel(file.size);
                const warningMessage =
                  file.lockedReason === 'too_large'
                    ? t('gistEditorModal.file-too-large-readonly', { size: sizeLabel })
                    : t('gistEditorModal.file-load-failed-readonly', { size: sizeLabel });

                return (
                  <div
                    key={file.id}
                    data-testid={`locked-gist-file-${file.filename}`}
                    className="space-y-2 rounded-lg bg-raised p-3 shadow-elev-1"
                  >
                    <div className="flex items-center gap-2">
                      <Input
                        id={`gist-file-name-${file.id}`}
                        aria-label={t('gistEditorModal.filename-v1', { v1: index + 1 })}
                        value={file.filename}
                        disabled
                        readOnly
                        className="min-w-0 flex-1 bg-sunken font-mono text-secondary"
                      />
                    </div>
                    <div
                      role="alert"
                      className="flex items-center justify-between gap-3 rounded-md border border-warning/40 bg-warning-tint px-3 py-2.5 text-label-sm text-foreground"
                    >
                      <div className="flex items-start gap-2">
                        <TriangleAlert
                          className="mt-0.5 size-4 shrink-0 text-warning"
                          aria-hidden="true"
                        />
                        <span>{warningMessage}</span>
                      </div>
                      {file.lockedReason === 'fetch_failed' &&
                        file.rawUrl &&
                        fetchGistFileRawRef.current && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={file.isRetryingRaw}
                            onClick={() => void retryLockedFile(file)}
                            className="shrink-0 gap-1.5"
                          >
                            <RefreshCw
                              className={`size-3.5 ${file.isRetryingRaw ? 'animate-spin' : ''}`}
                              aria-hidden="true"
                            />
                            {t('gistEditorModal.retry')}
                          </Button>
                        )}
                    </div>
                  </div>
                );
              }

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
                      {(() => {
                        const isTooLargeForAI = file.content.length > MAX_TEMPLATE_CONTENT_LENGTH;
                        const isAiOpen = aiRewriteFileId === file.id;
                        if (!aiConfigStatus.isConfigured) {
                          return (
                            <AISetupPopover reason={aiConfigStatus.reason} align="end">
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-8 shrink-0 gap-1.5 text-caption text-secondary hover:text-foreground"
                              >
                                <Sparkles className="size-3.5" aria-hidden="true" />
                                <span>{t('gistInlineAI.editor-assist-button')}</span>
                                <AISetupIndicatorDot />
                              </Button>
                            </AISetupPopover>
                          );
                        }
                        return (
                          <Button
                            type="button"
                            variant={isAiOpen ? 'secondary' : 'outline'}
                            size="sm"
                            disabled={isTooLargeForAI}
                            title={
                              isTooLargeForAI
                                ? t('gistInlineAI.file-too-large')
                                : t('gistInlineAI.editor-assist-button')
                            }
                            aria-expanded={isAiOpen}
                            onClick={() => {
                              if (isAiOpen) {
                                editorInlineAI.reset();
                                setAiRewriteFileId(null);
                              } else {
                                setAiRewriteFileId(file.id);
                                setAiCustomPrompt('');
                              }
                            }}
                            className={`h-8 shrink-0 gap-1.5 text-caption ${
                              isAiOpen
                                ? 'border-accent-solid/40 bg-accent-tint text-accent-text'
                                : ''
                            }`}
                          >
                            <Sparkles className="size-3.5" aria-hidden="true" />
                            <span>{t('gistInlineAI.editor-assist-button')}</span>
                          </Button>
                        );
                      })()}
                      <IconTooltipButton
                        label={t('gistEditorModal.delete-file')}
                        variant="ghost"
                        size="icon-sm"
                        onClick={() => removeFile(file.id)}
                        disabled={visibleFiles.length === 1}
                        className="text-tertiary hover:bg-destructive-tint hover:text-destructive"
                      >
                        <Trash2 className="size-4" aria-hidden="true" />
                      </IconTooltipButton>
                    </div>
                    {showFilenameEmptyError && (
                      <p id={filenameErrorId} className="text-label-sm text-destructive">
                        {t('gistEditorModal.filename-required')}
                      </p>
                    )}
                  </div>

                  {aiRewriteFileId === file.id && (
                    <div
                      data-testid={`gist-editor-ai-panel-${file.id}`}
                      className="space-y-2.5 rounded-md border border-accent-solid/30 bg-sunken/70 p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={editorInlineAI.isStreaming || !file.content.trim()}
                            onClick={() => void editorInlineAI.runPreset('refactor')}
                            className="h-7 gap-1 px-2 text-caption"
                          >
                            <Sparkles className="size-3" aria-hidden="true" />
                            {t('gistInlineAI.preset-refactor')}
                          </Button>
                          <div className="inline-flex items-center gap-1">
                            <Input
                              value={aiConvertLang}
                              onChange={(event) => setAiConvertLang(event.target.value)}
                              aria-label={t('gistInlineAI.target-language-label')}
                              placeholder="TypeScript"
                              className="h-7 w-28 px-2 text-caption"
                            />
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={editorInlineAI.isStreaming || !file.content.trim()}
                              onClick={() =>
                                void editorInlineAI.runPreset('convert', aiConvertLang)
                              }
                              className="h-7 px-2 text-caption"
                            >
                              {t('gistInlineAI.preset-convert')}
                            </Button>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {editorInlineAI.isStreaming && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => editorInlineAI.stop()}
                              className="h-7 gap-1 px-2 text-caption text-destructive"
                            >
                              <Square className="size-3" aria-hidden="true" />
                              {t('gistInlineAI.stop-generating')}
                            </Button>
                          )}
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t('gistInlineAI.close-assistant')}
                            onClick={() => {
                              editorInlineAI.reset();
                              setAiRewriteFileId(null);
                            }}
                            className="size-7 text-tertiary hover:text-foreground"
                          >
                            <X className="size-3.5" aria-hidden="true" />
                          </Button>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <Input
                          value={aiCustomPrompt}
                          onChange={(event) => setAiCustomPrompt(event.target.value)}
                          onKeyDown={(event) => {
                            if (
                              event.key === 'Enter' &&
                              !event.nativeEvent.isComposing &&
                              aiCustomPrompt.trim() &&
                              !editorInlineAI.isStreaming
                            ) {
                              event.preventDefault();
                              void editorInlineAI.askCustom(aiCustomPrompt);
                            }
                          }}
                          placeholder={t('gistInlineAI.editor-prompt-placeholder')}
                          aria-label={t('gistInlineAI.editor-prompt-placeholder')}
                          className="h-8 flex-1 text-caption"
                        />
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          disabled={editorInlineAI.isStreaming || !aiCustomPrompt.trim()}
                          onClick={() => void editorInlineAI.askCustom(aiCustomPrompt)}
                          className="h-8 shrink-0 gap-1.5 px-3 text-caption"
                        >
                          {editorInlineAI.isStreaming ? (
                            <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <Sparkles className="size-3.5" aria-hidden="true" />
                          )}
                          {t('gistInlineAI.generate-rewrite')}
                        </Button>
                      </div>

                      {editorInlineAI.error && (
                        <div
                          role="alert"
                          className="rounded-sm border border-destructive/30 bg-destructive-tint px-2.5 py-1.5 text-caption text-destructive"
                        >
                          {editorInlineAI.error}
                        </div>
                      )}

                      {proposedRewriteCode !== null && rewriteDiff && (
                        <div
                          data-testid="gist-editor-ai-diff-preview"
                          className="space-y-2 rounded-md border border-subtle bg-raised p-2.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 text-caption">
                              <span className="font-medium text-foreground">
                                {t('gistInlineAI.diff-preview-title')}
                              </span>
                              {!rewriteDiff.truncated && (
                                <span className="tabular-nums">
                                  <span className="text-success">+{rewriteDiff.additions}</span>{' '}
                                  <span className="text-destructive">-{rewriteDiff.deletions}</span>
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5">
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={editorInlineAI.isStreaming}
                                onClick={() => {
                                  editorInlineAI.reset();
                                  setAiRewriteFileId(null);
                                }}
                                className="h-7 px-2.5 text-caption"
                              >
                                {t('gistInlineAI.discard-changes')}
                              </Button>
                              <Button
                                type="button"
                                variant="primary"
                                size="sm"
                                disabled={editorInlineAI.isStreaming}
                                onClick={() => {
                                  markTouched(contentKey);
                                  updateFile(file.id, { content: proposedRewriteCode });
                                  editorInlineAI.reset();
                                  setAiRewriteFileId(null);
                                }}
                                className="h-7 gap-1 px-2.5 text-caption"
                              >
                                <Check className="size-3.5" aria-hidden="true" />
                                {t('gistInlineAI.apply-changes')}
                              </Button>
                            </div>
                          </div>

                          {rewriteDiff.truncated ? (
                            <p className="text-caption text-secondary">
                              {t('gistHistory.diff-truncated')}
                            </p>
                          ) : (
                            <ScrollableRegion
                              aria-label={t('gistInlineAI.diff-preview-title')}
                              className="max-h-56 overflow-auto rounded-sm border border-subtle bg-sunken font-mono text-caption leading-5"
                            >
                              {rewriteDiff.unified.map((line, lineIdx) => (
                                <div
                                  key={lineIdx}
                                  className={`flex px-2 ${
                                    line.type === 'added'
                                      ? 'bg-success-tint/50 text-foreground'
                                      : line.type === 'removed'
                                        ? 'bg-destructive-tint/50 text-foreground'
                                        : 'text-secondary'
                                  }`}
                                >
                                  <span className="w-5 shrink-0 select-none text-tertiary">
                                    {line.type === 'added'
                                      ? '+'
                                      : line.type === 'removed'
                                        ? '-'
                                        : ' '}
                                  </span>
                                  <span className="whitespace-pre-wrap wrap-anywhere">
                                    {line.content}
                                  </span>
                                </div>
                              ))}
                            </ScrollableRegion>
                          )}
                        </div>
                      )}
                    </div>
                  )}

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
        </div>
      )}
    </Modal>
  );
};

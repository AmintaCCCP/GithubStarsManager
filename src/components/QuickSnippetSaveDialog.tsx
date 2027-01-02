import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CircleAlert, Code2, Files, Loader2, RefreshCw } from 'lucide-react';
import { useT } from '../i18n/useT';
import type {
  DeepLinkSnippetRequest,
  QuickSnippetFileSummary,
  QuickSnippetPrefillErrorCode,
  QuickSnippetPrefillResult,
  QuickSnippetSavePayload,
} from '../features/repositories/hooks/useDesktopDeepLink';
import { Button } from './ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from './ui/dialog';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Switch } from './ui/switch';
import { Textarea } from './ui/textarea';

export interface QuickSnippetSaveDialogProps {
  request: DeepLinkSnippetRequest;
  onFetchGist: (gistId: string) => Promise<QuickSnippetPrefillResult>;
  onSave: (payload: QuickSnippetSavePayload) => Promise<boolean>;
  onClose: () => void;
}

type PendingOverwriteAction = { type: 'retry' } | { type: 'switch-file'; fileIndex: number };

const FETCH_ERROR_KEY_BY_CODE: Partial<Record<QuickSnippetPrefillErrorCode, string>> = {
  permission: 'quickSnippetError.token-permission-error',
  'not-found': 'quickSnippetError.not-found',
  'rate-limit': 'quickSnippetError.rate-limit',
  network: 'quickSnippetError.network',
};

interface FetchErrorState {
  errorCode?: QuickSnippetPrefillErrorCode;
  messageKey?: string;
  message: string;
}

/**
 * Lightweight standalone dialog for saving a deep-link or clipboard-captured
 * code snippet / Gist without coupling to the full Gist editor modal.
 */
export const QuickSnippetSaveDialog: React.FC<QuickSnippetSaveDialogProps> = ({
  request,
  onFetchGist,
  onSave,
  onClose,
}) => {
  const t = useT('gists');
  const [description, setDescription] = useState(request.title || '');
  const [filename, setFilename] = useState(request.filename || 'snippet.txt');
  const [content, setContent] = useState(request.content || '');
  const [isPublic, setIsPublic] = useState(request.isPublic);
  const [loadingGist, setLoadingGist] = useState(false);
  const [fetchError, setFetchError] = useState<FetchErrorState | null>(null);
  const [gistFiles, setGistFiles] = useState<QuickSnippetFileSummary[]>([]);
  const [selectedFileIndex, setSelectedFileIndex] = useState(0);
  const [isContentEdited, setIsContentEdited] = useState(false);
  const [pendingOverwrite, setPendingOverwrite] = useState<PendingOverwriteAction | null>(null);
  const [saving, setSaving] = useState(false);

  const activeFetchIdRef = useRef(0);

  const runFetchGist = useCallback(
    async (gistId: string, forceOverwrite: boolean) => {
      const fetchId = ++activeFetchIdRef.current;
      setLoadingGist(true);
      setFetchError(null);
      setPendingOverwrite(null);
      try {
        const prefill = await onFetchGist(gistId);
        if (activeFetchIdRef.current !== fetchId) return;
        if (!prefill || !prefill.ok) {
          setFetchError(
            prefill && !prefill.ok
              ? {
                  errorCode: prefill.errorCode,
                  messageKey: prefill.errorKey,
                  message: prefill.errorMessage,
                }
              : { messageKey: 'quickSnippetError.network', message: '' },
          );
          return;
        }
        setGistFiles(prefill.files);
        setSelectedFileIndex(0);
        setDescription((prev) =>
          forceOverwrite ? prefill.description : prev || prefill.description,
        );
        setFilename((prev) =>
          forceOverwrite || !prev || prev === 'snippet.txt' ? prefill.filename : prev,
        );
        setContent((prev) => (forceOverwrite ? prefill.content : prev || prefill.content));
        setIsPublic(prefill.isPublic);
        setIsContentEdited(false);
      } catch (err) {
        if (activeFetchIdRef.current !== fetchId) return;
        setFetchError(
          err instanceof Error && err.message
            ? { message: err.message }
            : { messageKey: 'quickSnippetError.network', message: '' },
        );
      } finally {
        if (activeFetchIdRef.current === fetchId) {
          setLoadingGist(false);
        }
      }
    },
    [onFetchGist],
  );

  const fetchErrorMessage = fetchError
    ? (() => {
        const key =
          fetchError.messageKey ??
          (fetchError.errorCode ? FETCH_ERROR_KEY_BY_CODE[fetchError.errorCode] : undefined);
        return key ? t(key) : fetchError.message;
      })()
    : null;

  useEffect(() => {
    activeFetchIdRef.current += 1;
    setDescription(request.title || '');
    setFilename(request.filename || 'snippet.txt');
    setContent(request.content || '');
    setIsPublic(request.isPublic);
    setFetchError(null);
    setGistFiles([]);
    setSelectedFileIndex(0);
    setIsContentEdited(false);
    setPendingOverwrite(null);

    if (!request.gistId || request.content.trim() !== '') {
      setLoadingGist(false);
      return;
    }

    void runFetchGist(request.gistId, false);

    return () => {
      activeFetchIdRef.current += 1;
    };
  }, [request, runFetchGist]);

  const applySelectedFile = (fileIndex: number) => {
    const file = gistFiles[fileIndex];
    if (!file) return;
    setSelectedFileIndex(fileIndex);
    setFilename(file.filename);
    setContent(file.content);
    setIsContentEdited(false);
    setPendingOverwrite(null);
  };

  const handleRetryFetch = () => {
    if (!request.gistId || loadingGist || saving) return;
    if (isContentEdited && content.trim().length > 0) {
      setPendingOverwrite({ type: 'retry' });
      return;
    }
    void runFetchGist(request.gistId, true);
  };

  const handleSelectFileChange = (nextIndex: number) => {
    if (nextIndex === selectedFileIndex || !gistFiles[nextIndex]) return;
    if (isContentEdited && content.trim().length > 0) {
      setPendingOverwrite({ type: 'switch-file', fileIndex: nextIndex });
      return;
    }
    applySelectedFile(nextIndex);
  };

  const handleConfirmOverwrite = () => {
    if (!pendingOverwrite) return;
    const action = pendingOverwrite;
    setPendingOverwrite(null);
    if (action.type === 'retry' && request.gistId) {
      void runFetchGist(request.gistId, true);
    } else if (action.type === 'switch-file') {
      applySelectedFile(action.fileIndex);
    }
  };

  const canSubmit =
    !saving && !loadingGist && content.trim().length > 0 && filename.trim().length > 0;

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    setSaving(true);
    try {
      await onSave({
        description: description.trim(),
        filename: filename.trim(),
        content,
        isPublic,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent className="sm:max-w-xl" data-testid="quick-snippet-save-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Code2 className="size-4 text-secondary" aria-hidden="true" />
            <span>{t('app:quickSnippetDialog.title')}</span>
          </DialogTitle>
          <DialogDescription>
            {request.gistUrl
              ? t('app:quickSnippetDialog.gist-source-hint', { url: request.gistUrl })
              : t('app:quickSnippetDialog.subtitle')}
          </DialogDescription>
        </DialogHeader>

        {fetchErrorMessage && (
          <div
            role="alert"
            data-testid="quick-snippet-fetch-error"
            className="flex items-start justify-between gap-3 rounded-md border border-destructive/30 bg-destructive-tint px-3.5 py-2.5 text-label-sm text-foreground"
          >
            <div className="flex min-w-0 items-start gap-2.5">
              <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
              <div className="min-w-0 space-y-0.5">
                <p className="font-medium text-foreground">
                  {t('quickSnippetDialog.fetch-failed-title')}
                </p>
                <p className="leading-[18px] text-secondary">{fetchErrorMessage}</p>
              </div>
            </div>
            {request.gistId && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleRetryFetch}
                disabled={loadingGist || saving}
                className="h-7 shrink-0 gap-1.5 border-destructive/30 bg-transparent px-2.5 text-label-sm hover:bg-destructive/10"
              >
                <RefreshCw
                  className={loadingGist ? 'size-3 animate-spin' : 'size-3'}
                  aria-hidden="true"
                />
                <span>{t('quickSnippetDialog.retry-fetch')}</span>
              </Button>
            )}
          </div>
        )}

        {pendingOverwrite && (
          <div
            role="alert"
            data-testid="quick-snippet-overwrite-confirm"
            className="flex items-center justify-between gap-3 rounded-md border border-warning/40 bg-warning-tint px-3.5 py-2.5 text-label-sm text-foreground"
          >
            <p className="min-w-0 leading-[18px]">
              {t('quickSnippetDialog.overwrite-confirm-message')}
            </p>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setPendingOverwrite(null)}
              >
                {t('quickSnippetDialog.overwrite-cancel-action')}
              </Button>
              <Button type="button" variant="primary" size="sm" onClick={handleConfirmOverwrite}>
                {t('quickSnippetDialog.overwrite-confirm-action')}
              </Button>
            </div>
          </div>
        )}

        <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-3.5">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="quick-snippet-description">
              {t('app:quickSnippetDialog.description-label')}
            </Label>
            <Input
              id="quick-snippet-description"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder={t('app:quickSnippetDialog.description-placeholder')}
              disabled={loadingGist || saving}
            />
          </div>

          {gistFiles.length > 1 && (
            <div
              data-testid="quick-snippet-multi-file-bar"
              className="flex flex-col gap-2 rounded-md border border-subtle bg-sunken px-3 py-2.5"
            >
              <div className="flex items-center gap-2 text-label-sm text-secondary">
                <Files className="size-3.5 shrink-0 text-accent-text" aria-hidden="true" />
                <span>
                  {t('quickSnippetDialog.multi-file-notice', { count: gistFiles.length })}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <Label
                  htmlFor="quick-snippet-file-select"
                  className="shrink-0 text-label-sm text-secondary"
                >
                  {t('quickSnippetDialog.select-file-label')}
                </Label>
                <Select
                  value={String(selectedFileIndex)}
                  onValueChange={(value) => handleSelectFileChange(Number(value))}
                  disabled={loadingGist || saving}
                >
                  <SelectTrigger
                    id="quick-snippet-file-select"
                    aria-label={t('quickSnippetDialog.select-file-label')}
                    className="h-8 min-w-0 flex-1 bg-paper font-mono text-label-sm"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {gistFiles.map((file, index) => (
                      <SelectItem
                        key={`${file.filename}-${index}`}
                        value={String(index)}
                        className="font-mono text-label-sm"
                      >
                        {file.filename}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="quick-snippet-filename">
              {t('app:quickSnippetDialog.filename-label')}
            </Label>
            <Input
              id="quick-snippet-filename"
              value={filename}
              onChange={(event) => setFilename(event.target.value)}
              placeholder="snippet.ts"
              className="font-mono"
              disabled={loadingGist || saving}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="quick-snippet-content">
                {t('app:quickSnippetDialog.content-label')}
              </Label>
              {loadingGist && (
                <span className="inline-flex items-center gap-1 text-label-sm text-secondary">
                  <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                  <span>{t('app:quickSnippetDialog.loading-gist')}</span>
                </span>
              )}
            </div>
            <Textarea
              id="quick-snippet-content"
              value={content}
              onChange={(event) => {
                setContent(event.target.value);
                setIsContentEdited(true);
              }}
              placeholder={t('app:quickSnippetDialog.content-placeholder')}
              rows={8}
              className="font-mono text-label-sm"
              disabled={loadingGist || saving}
            />
          </div>

          <div className="flex items-center justify-between rounded-md border border-subtle bg-sunken px-3 py-2">
            <Label
              htmlFor="quick-snippet-public"
              className="cursor-pointer text-label-sm text-secondary"
            >
              {t('app:quickSnippetDialog.public-toggle')}
            </Label>
            <Switch
              id="quick-snippet-public"
              checked={isPublic}
              onCheckedChange={setIsPublic}
              disabled={loadingGist || saving}
            />
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
              {t('app:quickSnippetDialog.cancel')}
            </Button>
            <Button type="submit" variant="primary" disabled={!canSubmit}>
              {saving ? t('app:quickSnippetDialog.saving') : t('app:quickSnippetDialog.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

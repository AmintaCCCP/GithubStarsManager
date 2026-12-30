import React, { useEffect, useState } from 'react';
import { Code2, Loader2 } from 'lucide-react';
import { useT } from '../i18n/useT';
import type {
  DeepLinkSnippetRequest,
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
import { Switch } from './ui/switch';
import { Textarea } from './ui/textarea';

export interface QuickSnippetSaveDialogProps {
  request: DeepLinkSnippetRequest;
  onFetchGist: (gistId: string) => Promise<QuickSnippetPrefillResult | null>;
  onSave: (payload: QuickSnippetSavePayload) => Promise<boolean>;
  onClose: () => void;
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
  const t = useT('app');
  const [description, setDescription] = useState(request.title || '');
  const [filename, setFilename] = useState(request.filename || 'snippet.txt');
  const [content, setContent] = useState(request.content || '');
  const [isPublic, setIsPublic] = useState(request.isPublic);
  const [loadingGist, setLoadingGist] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDescription(request.title || '');
    setFilename(request.filename || 'snippet.txt');
    setContent(request.content || '');
    setIsPublic(request.isPublic);

    if (!request.gistId || request.content.trim() !== '') {
      setLoadingGist(false);
      return;
    }

    let cancelled = false;
    setLoadingGist(true);
    void onFetchGist(request.gistId)
      .then((prefill) => {
        if (cancelled || !prefill) return;
        setDescription((prev) => prev || prefill.description);
        setFilename((prev) => (prev && prev !== 'snippet.txt' ? prev : prefill.filename));
        setContent((prev) => prev || prefill.content);
        setIsPublic(prefill.isPublic);
      })
      .finally(() => {
        if (!cancelled) setLoadingGist(false);
      });

    return () => {
      cancelled = true;
    };
  }, [onFetchGist, request]);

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
            <span>{t('quickSnippetDialog.title')}</span>
          </DialogTitle>
          <DialogDescription>
            {request.gistUrl
              ? t('quickSnippetDialog.gist-source-hint', { url: request.gistUrl })
              : t('quickSnippetDialog.subtitle')}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-3.5">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="quick-snippet-description">
              {t('quickSnippetDialog.description-label')}
            </Label>
            <Input
              id="quick-snippet-description"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder={t('quickSnippetDialog.description-placeholder')}
              disabled={loadingGist || saving}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="quick-snippet-filename">{t('quickSnippetDialog.filename-label')}</Label>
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
              <Label htmlFor="quick-snippet-content">{t('quickSnippetDialog.content-label')}</Label>
              {loadingGist && (
                <span className="inline-flex items-center gap-1 text-label-sm text-secondary">
                  <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                  <span>{t('quickSnippetDialog.loading-gist')}</span>
                </span>
              )}
            </div>
            <Textarea
              id="quick-snippet-content"
              value={content}
              onChange={(event) => setContent(event.target.value)}
              placeholder={t('quickSnippetDialog.content-placeholder')}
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
              {t('quickSnippetDialog.public-toggle')}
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
              {t('quickSnippetDialog.cancel')}
            </Button>
            <Button type="submit" variant="primary" disabled={!canSubmit}>
              {saving ? t('quickSnippetDialog.saving') : t('quickSnippetDialog.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

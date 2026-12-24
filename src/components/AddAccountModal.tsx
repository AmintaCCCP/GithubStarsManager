import React, { useEffect, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { useT } from '../i18n/useT';
import { DUPLICATE_ACCOUNT_ERROR } from '../hooks/useAccountProfiles';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { PasswordInput } from './ui/password-input';
import { Modal } from './Modal';

interface AddAccountModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (token: string, copySettings: boolean) => Promise<void>;
}

export const AddAccountModal: React.FC<AddAccountModalProps> = ({
  open,
  onOpenChange,
  onSubmit,
}) => {
  const t = useT('app');
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [copySettings, setCopySettings] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setToken('');
      setShowToken(false);
      setCopySettings(true);
      setError(null);
    }
  }, [open]);

  const handleClose = () => {
    if (submitting) return;
    setToken('');
    setShowToken(false);
    setCopySettings(true);
    setError(null);
    onOpenChange(false);
  };

  const hasUnsavedChanges = token.trim().length > 0 || !copySettings;

  const handleSubmit = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!token.trim()) {
      setError(t('accountSwitcher.token-required'));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit(token.trim(), copySettings);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      const status =
        typeof (err as { status?: unknown })?.status === 'number'
          ? (err as { status: number }).status
          : undefined;
      const isAuthError = status === 401 || /\b401\b|bad credentials|unauthorized/i.test(msg);
      if (msg === DUPLICATE_ACCOUNT_ERROR) {
        setError(t('accountSwitcher.duplicate-account-error'));
      } else if (isAuthError || !msg) {
        setError(t('accountSwitcher.token-validation-failed'));
      } else {
        setError(msg);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={open}
      onClose={handleClose}
      title={t('accountSwitcher.add-account-title')}
      maxWidth="sm:max-w-md"
      hasUnsavedChanges={hasUnsavedChanges}
      closeDisabled={submitting}
    >
      {({ requestClose }) => (
        <form onSubmit={handleSubmit} className="space-y-4">
          <p className="text-label text-secondary">
            {t('accountSwitcher.add-account-description')}
          </p>

          <div className="space-y-1.5">
            <label htmlFor="add-account-pat" className="text-label font-medium text-foreground">
              {t('accountSwitcher.github-pat-label')}
            </label>
            <PasswordInput
              id="add-account-pat"
              visible={showToken}
              onVisibleChange={setShowToken}
              showLabel={t('accountSwitcher.show-token')}
              hideLabel={t('accountSwitcher.hide-token')}
              value={token}
              onChange={(e) => {
                setToken(e.target.value);
                if (error) setError(null);
              }}
              placeholder={t('accountSwitcher.github-pat-placeholder')}
              autoComplete="off"
              disabled={submitting}
            />
          </div>

          <div className="flex items-start gap-2.5 rounded-md bg-sunken px-3 py-2.5 shadow-elev-0">
            <Checkbox
              id="add-account-copy-settings"
              checked={copySettings}
              onCheckedChange={(checked) => setCopySettings(checked === true)}
              disabled={submitting}
              className="mt-0.5"
            />
            <label
              htmlFor="add-account-copy-settings"
              className="cursor-pointer text-label leading-snug text-foreground"
            >
              {t('accountSwitcher.copy-general-settings')}
            </label>
          </div>

          {error && (
            <p
              className="rounded-md bg-destructive-tint px-3 py-2 text-label-sm text-destructive"
              role="alert"
            >
              {error}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={requestClose} disabled={submitting}>
              {t('accountSwitcher.cancel')}
            </Button>
            <Button type="submit" variant="primary" disabled={submitting || !token.trim()}>
              {submitting && <LoaderCircle className="mr-1.5 size-4 animate-spin" />}
              {t('accountSwitcher.add-and-switch')}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
};

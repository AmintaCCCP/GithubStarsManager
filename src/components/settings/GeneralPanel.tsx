import { TranslateFn } from '../../i18n/useT';
import React, { useState } from 'react';
import {
  ArrowRight,
  ClipboardPaste,
  ExternalLink,
  EyeOff,
  Key,
  Keyboard,
  Mail,
  Monitor,
  Package,
  PanelBottomClose,
  RefreshCw,
} from 'lucide-react';
import { Github, Twitter } from '../ui/brand-icons';
import { UpdateChecker } from '../UpdateChecker';
import { useAppStore } from '../../store/useAppStore';
import { useShallow } from 'zustand/react/shallow';
import { version } from '../../../package.json';
import { PROJECT_REPO_URL } from '../../constants/project';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../ui/dialog';
import { FormField } from '../ui/form-field';
import { PasswordInput } from '../ui/password-input';
import { Switch } from '../ui/switch';
import { useDesktopActions } from '../../features/settings/hooks/useDesktopActions';
import {
  DEFAULT_GLOBAL_QUICK_SEARCH_SHORTCUT,
  formatAcceleratorForDisplay,
  keyboardEventToAccelerator,
} from '../../features/command-palette/application/shortcutUtils';
import { detectDevicePlatformSync } from '../../utils/deviceTarget';
import { composeAccessibleName } from '../../utils/accessibleName';
import {
  useGitHubTokenActions,
  type GitHubTokenField,
} from '../../features/settings/hooks/useGitHubTokenActions';
import { useFormValidation } from '../../hooks/useFormValidation';
import { GitHubTokenPermissions } from '../GitHubTokenPermissions';
import {
  SettingsCard,
  SettingsDivider,
  SettingsNotice,
  SettingsPageStack,
  SettingsRow,
  SettingsSection,
} from './SettingsPrimitives';
import { useSettingsDirtyGuard } from './SettingsDirtyContext';
import { BookmarkletWizardCard } from './BookmarkletWizardCard';

interface GeneralPanelProps {
  t: TranslateFn;
}

export const GeneralPanel: React.FC<GeneralPanelProps> = ({ t }) => {
  const { user, storedGitHubToken, autoUpdateCheckEnabled, setAutoUpdateCheckEnabled } =
    useAppStore(
      useShallow((state) => ({
        user: state.user,
        storedGitHubToken: state.githubToken,
        autoUpdateCheckEnabled: state.autoUpdateCheckEnabled,
        setAutoUpdateCheckEnabled: state.setAutoUpdateCheckEnabled,
      })),
    );
  const desktop = useDesktopActions();
  const githubToken = useGitHubTokenActions();
  const tokenValidation = useFormValidation<GitHubTokenField>();
  const [guideOpen, setGuideOpen] = useState(false);
  const [isRecordingShortcut, setIsRecordingShortcut] = useState(false);
  const [shortcutHintError, setShortcutHintError] = useState<string | null>(null);
  const isMac = detectDevicePlatformSync() === 'macos';
  const activeShortcut =
    desktop.prefs?.globalQuickSearchShortcut || DEFAULT_GLOBAL_QUICK_SEARCH_SHORTCUT;
  const quickSearchEnabled = desktop.prefs?.globalQuickSearchEnabled !== false;

  const handleShortcutKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (!isRecordingShortcut) return;
    if (event.key === 'Tab') return;
    event.preventDefault();
    event.stopPropagation();

    if (event.key === 'Escape') {
      setIsRecordingShortcut(false);
      setShortcutHintError(null);
      return;
    }

    if (['Control', 'Shift', 'Alt', 'Meta', 'OS'].includes(event.key)) {
      return;
    }

    const accelerator = keyboardEventToAccelerator({
      key: event.key,
      code: event.code,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
      shiftKey: event.shiftKey,
    });

    if (!accelerator) {
      setShortcutHintError(t('generalPanel.quick-search-shortcut-invalid-hint'));
      return;
    }

    setShortcutHintError(null);
    setIsRecordingShortcut(false);
    void desktop.setGlobalQuickSearchShortcut(accelerator);
  };

  const handleUpdateToken = async (): Promise<boolean> => {
    tokenValidation.clearAllErrors();
    const result = await githubToken.updateToken();
    if (result && !result.ok && result.fieldErrors) {
      tokenValidation.setFieldErrors(result.fieldErrors, { fieldOrder: ['token'] });
    }
    return Boolean(result?.ok);
  };

  const trimmedTokenInput = githubToken.tokenInput.trim();
  const currentStoredToken = (storedGitHubToken ?? '').trim();
  const isTokenDirty = trimmedTokenInput !== currentStoredToken;

  useSettingsDirtyGuard({
    isDirty: isTokenDirty,
    onSave: handleUpdateToken,
    onDiscard: () => {
      githubToken.setTokenInput(currentStoredToken);
      tokenValidation.clearAllErrors();
    },
  });

  return (
    <SettingsPageStack>
      <SettingsSection title={t('generalPanel.check-for-updates')}>
        <SettingsCard>
          <SettingsRow
            icon={<RefreshCw />}
            title={t('generalPanel.auto-update-check')}
            description={t('generalPanel.auto-update-check-hint')}
          >
            <Switch
              aria-label={t('generalPanel.auto-update-check')}
              checked={autoUpdateCheckEnabled}
              onCheckedChange={setAutoUpdateCheckEnabled}
            />
          </SettingsRow>
          <SettingsDivider />
          <UpdateChecker
            renderRow={(trigger) => (
              <SettingsRow
                icon={<Package />}
                title={t('generalPanel.current-version-v-version', { version })}
                description={t('generalPanel.check-if-a-new-version-is-available')}
              >
                {trigger}
              </SettingsRow>
            )}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title={t('generalPanel.github-token')}
        actions={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setGuideOpen(true)}
            className="text-secondary hover:text-foreground"
          >
            <span>{t('generalPanel.token-permission-guide')}</span>
            <ArrowRight className="size-3.5" />
          </Button>
        }
      >
        <SettingsCard>
          <div className="flex flex-col gap-3 px-3.5 py-3">
            <div className="flex items-start gap-3">
              <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-tertiary">
                <Key className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <label
                  htmlFor="settings-github-token"
                  className="block text-label font-medium text-foreground"
                >
                  GitHub Personal Access Token {/* i18n-allow-literal */}
                </label>
                <p className="mt-px text-label-sm leading-[18px] text-secondary">
                  {user?.login
                    ? t('generalPanel.account-token-hint', { login: user.login })
                    : t('generalPanel.token-hint')}
                </p>
              </div>
            </div>
            <FormField
              id="settings-github-token"
              error={tokenValidation.errors.token}
              className="pl-7"
            >
              {(fieldProps) => (
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <PasswordInput
                    {...fieldProps}
                    ref={tokenValidation.registerField('token')}
                    autoComplete="new-password"
                    placeholder="ghp_xxxxxxxxxxxxxxxxxxxx"
                    value={githubToken.tokenInput}
                    onChange={(event) => {
                      tokenValidation.clearError('token');
                      githubToken.setTokenInput(event.target.value);
                    }}
                    disabled={githubToken.isSaving}
                    containerClassName="flex-1"
                  />
                  <Button
                    type="button"
                    variant="primary"
                    size="lg"
                    onClick={() => {
                      void handleUpdateToken();
                    }}
                    disabled={githubToken.isSaving || !isTokenDirty}
                  >
                    {githubToken.isSaving
                      ? t('generalPanel.updating')
                      : t('generalPanel.update-token')}
                  </Button>
                </div>
              )}
            </FormField>
          </div>
        </SettingsCard>
      </SettingsSection>

      <Dialog open={guideOpen} onOpenChange={setGuideOpen}>
        <DialogContent className="max-h-[80vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('generalPanel.token-permission-guide')}</DialogTitle>
          </DialogHeader>
          <GitHubTokenPermissions heading={false} />
        </DialogContent>
      </Dialog>

      {desktop.supported && (
        <SettingsSection title={t('generalPanel.desktop')}>
          <SettingsCard>
            <SettingsRow
              icon={<Monitor />}
              title={t('generalPanel.launch-at-startup')}
              description={t('generalPanel.start-the-client-automatically-after-login-off-b')}
            >
              <Switch
                aria-label={t('generalPanel.launch-at-startup')}
                checked={desktop.prefs.autoLaunch}
                disabled={desktop.loading || desktop.saving}
                onCheckedChange={(checked) => {
                  void desktop.toggleAutoLaunch(checked);
                }}
              />
            </SettingsRow>
            <SettingsDivider />
            <SettingsRow
              icon={<PanelBottomClose />}
              title={t('generalPanel.minimize-to-tray-on-close')}
              description={t('generalPanel.keep-running-in-the-tray-after-closing-right-cli')}
            >
              <Switch
                aria-label={t('generalPanel.minimize-to-tray-on-close')}
                checked={desktop.prefs.closeToTray}
                disabled={desktop.loading || desktop.saving}
                onCheckedChange={(checked) => {
                  void desktop.toggleCloseToTray(checked);
                }}
              />
            </SettingsRow>
            <SettingsDivider />
            <SettingsRow
              icon={<EyeOff />}
              title={t('generalPanel.hide-to-tray-on-minimize')}
              description={t('generalPanel.hide-to-the-tray-when-minimizing-on-by-default')}
            >
              <Switch
                aria-label={t('generalPanel.hide-to-tray-on-minimize')}
                checked={desktop.prefs.minimizeToTray}
                disabled={desktop.loading || desktop.saving}
                onCheckedChange={(checked) => {
                  void desktop.toggleMinimizeToTray(checked);
                }}
              />
            </SettingsRow>
            <SettingsDivider />
            <SettingsRow
              icon={<Keyboard />}
              title={t('generalPanel.global-quick-search-shortcut')}
              description={t('generalPanel.global-quick-search-shortcut-hint')}
            >
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="global-quick-search-recorder"
                  aria-label={composeAccessibleName(
                    isRecordingShortcut
                      ? t('generalPanel.quick-search-press-keys')
                      : formatAcceleratorForDisplay(activeShortcut, isMac),
                    t('generalPanel.global-quick-search-shortcut'),
                  )}
                  aria-pressed={isRecordingShortcut}
                  disabled={desktop.loading || desktop.saving}
                  onClick={() => {
                    setShortcutHintError(null);
                    setIsRecordingShortcut((prev) => !prev);
                  }}
                  onBlur={() => setIsRecordingShortcut(false)}
                  onKeyDown={handleShortcutKeyDown}
                  className={`inline-flex h-control min-w-[148px] items-center justify-center rounded-md border px-3 font-mono text-label-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    isRecordingShortcut
                      ? 'border-primary bg-accent-tint text-foreground'
                      : 'border-default bg-sunken text-foreground hover:bg-fill-hover'
                  } disabled:cursor-not-allowed disabled:opacity-50`}
                >
                  {isRecordingShortcut
                    ? t('generalPanel.quick-search-press-keys')
                    : formatAcceleratorForDisplay(activeShortcut, isMac)}
                </button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={
                    desktop.loading ||
                    desktop.saving ||
                    activeShortcut === DEFAULT_GLOBAL_QUICK_SEARCH_SHORTCUT
                  }
                  onClick={() => {
                    setShortcutHintError(null);
                    setIsRecordingShortcut(false);
                    void desktop.resetGlobalQuickSearchShortcut();
                  }}
                >
                  {t('generalPanel.quick-search-reset-default')}
                </Button>
                <Switch
                  aria-label={t('generalPanel.global-quick-search-shortcut')}
                  checked={quickSearchEnabled}
                  disabled={desktop.loading || desktop.saving}
                  onCheckedChange={(checked) => {
                    setShortcutHintError(null);
                    setIsRecordingShortcut(false);
                    void desktop.toggleGlobalQuickSearch(checked);
                  }}
                />
              </div>
            </SettingsRow>
            <SettingsDivider />
            <SettingsRow
              icon={<ClipboardPaste />}
              title={t('generalPanel.clipboard-focus-detect')}
              description={t('generalPanel.clipboard-focus-detect-hint')}
            >
              <Switch
                aria-label={t('generalPanel.clipboard-focus-detect')}
                checked={Boolean(desktop.prefs.clipboardFocusDetectEnabled)}
                disabled={desktop.loading || desktop.saving}
                onCheckedChange={(checked) => {
                  void desktop.toggleClipboardFocusDetect?.(checked);
                }}
              />
            </SettingsRow>
          </SettingsCard>
          {(shortcutHintError || desktop.error) && (
            <SettingsNotice tone="destructive" role="alert">
              {shortcutHintError || desktop.error}
            </SettingsNotice>
          )}
          <BookmarkletWizardCard t={t} />
        </SettingsSection>
      )}

      <SettingsSection>
        <SettingsCard>
          <SettingsRow
            icon={<Mail />}
            title={t('generalPanel.contact-information')}
            description={t('generalPanel.if-you-encounter-any-issues-or-have-suggestions')}
            align="start"
            controlLayout="stack-on-mobile"
          >
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="md"
                onClick={() => {
                  const newWindow = window.open(
                    'https://x.com/GoodMan_Lee',
                    '_blank',
                    'noopener,noreferrer',
                  );
                  if (newWindow) newWindow.opener = null;
                }}
              >
                <Twitter className="size-4" />
                <span>Twitter</span>
                <ExternalLink className="size-3.5 text-tertiary" />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="md"
                onClick={() => {
                  const newWindow = window.open(PROJECT_REPO_URL, '_blank', 'noopener,noreferrer');
                  if (newWindow) newWindow.opener = null;
                }}
              >
                <Github className="size-4" />
                <span>{t('generalPanel.github')}</span>
                <ExternalLink className="size-3.5 text-tertiary" />
              </Button>
            </div>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
    </SettingsPageStack>
  );
};

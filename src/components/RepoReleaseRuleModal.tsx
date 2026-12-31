import React, { useEffect, useMemo, useState } from 'react';
import {
  AppWindow,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleX,
  FolderSearch,
  Funnel,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
  Terminal,
} from 'lucide-react';
import { useT } from '../i18n/useT';
import { Modal } from './Modal';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Switch } from './ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import type { Release } from '../types';
import {
  DEFAULT_REPO_RELEASE_RULE,
  type LocalAppTarget,
  type PostDownloadHookType,
  type ReleasePrereleaseMode,
  type RepoReleaseRule,
} from '../types/releaseMonitor';
import {
  previewRuleMatches,
  validateRepoReleaseRule,
} from '../features/releases/application/releaseRuleEngine';
import {
  getStableLocalAppKey,
  matchLocalAppsToRepos,
  type LocalAppMatchCandidate,
} from '../features/releases/application/localAppMatcher';
import { useLocalAppUpdater } from '../features/releases/hooks/useLocalAppUpdater';

export interface RepoReleaseRuleModalProps {
  isOpen: boolean;
  repoFullName: string | null;
  currentRule: RepoReleaseRule | undefined;
  globalIncludePreRelease: boolean;
  sampleReleases: Release[];
  suggestedApps?: LocalAppMatchCandidate[];
  onClose: () => void;
  onSave: (repoFullName: string, rule: RepoReleaseRule) => void;
}

export const RepoReleaseRuleModal: React.FC<RepoReleaseRuleModalProps> = ({
  isOpen,
  repoFullName,
  currentRule,
  globalIncludePreRelease,
  sampleReleases,
  suggestedApps,
  onClose,
  onSave,
}) => {
  const t = useT('releases');
  const [draft, setDraft] = useState<RepoReleaseRule>(DEFAULT_REPO_RELEASE_RULE);
  const [showAppPicker, setShowAppPicker] = useState(false);
  const [appFilterQuery, setAppFilterQuery] = useState('');
  const [hookSectionOpen, setHookSectionOpen] = useState(false);
  const [probeFeedback, setProbeFeedback] = useState<string | null>(null);

  const {
    isDesktop,
    scanningApps,
    scannedApps,
    probingVersion,
    scanApps,
    probeTargetVersion,
    selectLocalPath,
  } = useLocalAppUpdater(null);

  useEffect(() => {
    if (!isOpen) return;
    setDraft(currentRule ? { ...currentRule } : { ...DEFAULT_REPO_RELEASE_RULE });
    setShowAppPicker(false);
    setAppFilterQuery('');
    setProbeFeedback(null);
    setHookSectionOpen(Boolean(currentRule?.post_download_hook?.enabled));
  }, [isOpen, currentRule, repoFullName]);

  const validation = useMemo(() => validateRepoReleaseRule(draft), [draft]);

  const previewItems = useMemo(() => {
    if (!validation.valid) return [];
    return previewRuleMatches(sampleReleases.slice(0, 12), globalIncludePreRelease, draft);
  }, [sampleReleases, draft, globalIncludePreRelease, validation.valid]);

  const effectiveSuggestedApps = useMemo(() => {
    if (draft.local_target || draft.installed_version?.trim()) return [];
    if (suggestedApps && suggestedApps.length > 0) return suggestedApps;
    if (!isDesktop || !repoFullName || scannedApps.length === 0) return [];
    const repoKey = repoFullName.trim().toLowerCase();
    const matched = matchLocalAppsToRepos(scannedApps, [{ full_name: repoFullName }], {
      [repoKey]: draft,
    });
    const combined = [
      ...matched.autoBindable.filter((item) => item.repoKey === repoKey),
      ...(matched.candidatesByRepo[repoKey] ?? []),
    ];
    return combined.slice(0, 3);
  }, [suggestedApps, isDesktop, repoFullName, scannedApps, draft]);

  const filteredApps = useMemo(() => {
    const q = appFilterQuery.trim().toLowerCase();
    if (!q) return scannedApps;
    return scannedApps.filter(
      (app) =>
        app.display_name.toLowerCase().includes(q) ||
        (app.bundle_id || '').toLowerCase().includes(q) ||
        (app.install_path || '').toLowerCase().includes(q),
    );
  }, [scannedApps, appFilterQuery]);

  const handleOpenAppPicker = async () => {
    setShowAppPicker((prev) => !prev);
    if (!showAppPicker && scannedApps.length === 0) {
      await scanApps();
    }
  };

  const handleSelectScannedApp = (app: (typeof scannedApps)[number]) => {
    const nextTarget: LocalAppTarget = {
      type: app.type,
      display_name: app.display_name,
      bundle_id: app.bundle_id,
      registry_key: app.registry_key,
      install_path: app.install_path,
      team_id: app.team_id,
    };
    setDraft((prev) => ({
      ...prev,
      local_target: nextTarget,
      installed_version: app.version || prev.installed_version || '',
      installed_at: app.version ? new Date().toISOString() : prev.installed_at,
    }));
    setShowAppPicker(false);
    setProbeFeedback(null);
  };

  const handleBrowsePath = async () => {
    const picked = await selectLocalPath('executable');
    if (!picked || picked.canceled || !picked.filePath) return;
    const target: LocalAppTarget = picked.appInfo
      ? {
          type: 'macos_app',
          display_name: picked.appInfo.display_name,
          bundle_id: picked.appInfo.bundle_id,
          install_path: picked.filePath,
          team_id: picked.appInfo.team_id,
        }
      : {
          type: 'executable',
          display_name: picked.filePath.split(/[\\/]/).pop() || picked.filePath,
          install_path: picked.filePath,
          version_args: ['--version'],
        };
    setDraft((prev) => ({
      ...prev,
      local_target: target,
      installed_version: picked.appInfo?.version || prev.installed_version || '',
      installed_at: picked.appInfo?.version ? new Date().toISOString() : prev.installed_at,
    }));
    if (!picked.appInfo?.version) {
      const probed = await probeTargetVersion(target);
      if (probed.ok && probed.version) {
        setDraft((prev) => ({
          ...prev,
          installed_version: probed.version,
          installed_at: new Date().toISOString(),
        }));
      }
    }
  };

  const handleProbeVersion = async () => {
    if (!draft.local_target) return;
    setProbeFeedback(null);
    const res = await probeTargetVersion(draft.local_target);
    if (res.ok && res.version) {
      setDraft((prev) => ({
        ...prev,
        installed_version: res.version,
        installed_at: new Date().toISOString(),
      }));
      setProbeFeedback(t('localUpdater.probe-success', { version: res.version }));
    } else {
      setProbeFeedback(t('localUpdater.probe-failed'));
    }
  };

  const handleReset = () => {
    setDraft({
      ...DEFAULT_REPO_RELEASE_RULE,
      local_target: null,
      post_download_hook: null,
      installed_version: '',
    });
  };

  const handleSave = () => {
    if (!repoFullName || !validation.valid) return;
    onSave(repoFullName, draft);
    onClose();
  };

  const baselineRule = currentRule ?? DEFAULT_REPO_RELEASE_RULE;
  const hasUnsavedChanges =
    draft.prerelease_mode !== baselineRule.prerelease_mode ||
    draft.version_include_regex !== baselineRule.version_include_regex ||
    draft.version_exclude_regex !== baselineRule.version_exclude_regex ||
    (draft.installed_version || '') !== (baselineRule.installed_version || '') ||
    JSON.stringify(draft.local_target || null) !==
      JSON.stringify(baselineRule.local_target || null) ||
    JSON.stringify(draft.post_download_hook || null) !==
      JSON.stringify(baselineRule.post_download_hook || null);

  return (
    <Modal
      isOpen={isOpen && Boolean(repoFullName)}
      onClose={onClose}
      hasUnsavedChanges={hasUnsavedChanges}
      title={t('releaseMonitor.repo-rule-title', { repo: repoFullName ?? '' })}
      maxWidth="max-w-xl"
      scrollable
      footer={({ requestClose }) => (
        <div className="flex items-center justify-between gap-2">
          <Button type="button" variant="ghost" onClick={handleReset} className="gap-1.5">
            <RotateCcw className="size-3.5" />
            {t('releaseMonitor.reset-rule')}
          </Button>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" onClick={requestClose}>
              {t('releaseMonitor.cancel')}
            </Button>
            <Button
              type="button"
              variant="primary"
              disabled={!validation.valid}
              onClick={handleSave}
            >
              {t('releaseMonitor.save')}
            </Button>
          </div>
        </div>
      )}
    >
      <div className="space-y-4">
        <p className="text-label-sm text-secondary">{t('releaseMonitor.repo-rule-description')}</p>

        {/* Prerelease Mode */}
        <div className="space-y-1.5">
          <label
            htmlFor="repo-release-prerelease-mode"
            className="block text-label-sm font-medium text-foreground"
          >
            {t('releaseMonitor.prerelease-mode')}
          </label>
          <Select
            value={draft.prerelease_mode}
            onValueChange={(value) =>
              setDraft((prev) => ({
                ...prev,
                prerelease_mode: value as ReleasePrereleaseMode,
              }))
            }
          >
            <SelectTrigger
              id="repo-release-prerelease-mode"
              aria-label={t('releaseMonitor.prerelease-mode')}
              className="h-control w-full text-label-sm"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="inherit">
                {t('releaseMonitor.prerelease-inherit', {
                  global: globalIncludePreRelease
                    ? t('releaseMonitor.prerelease-include')
                    : t('releaseMonitor.prerelease-exclude'),
                })}
              </SelectItem>
              <SelectItem value="include">{t('releaseMonitor.prerelease-include')}</SelectItem>
              <SelectItem value="exclude">{t('releaseMonitor.prerelease-exclude')}</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {/* Include Regex */}
        <div className="space-y-1.5">
          <label
            htmlFor="repo-release-include-regex"
            className="block text-label-sm font-medium text-foreground"
          >
            {t('releaseMonitor.include-regex')}
          </label>
          <Input
            id="repo-release-include-regex"
            value={draft.version_include_regex}
            onChange={(e) =>
              setDraft((prev) => ({ ...prev, version_include_regex: e.target.value }))
            }
            placeholder="^v\\d+\\.\\d+\\.\\d+$"
            className="h-control font-mono text-label-sm"
          />
          {validation.includeError ? (
            <p className="text-caption text-destructive">{validation.includeError.errorMessage}</p>
          ) : (
            <p className="text-caption text-tertiary">{t('releaseMonitor.include-regex-hint')}</p>
          )}
        </div>

        {/* Exclude Regex */}
        <div className="space-y-1.5">
          <label
            htmlFor="repo-release-exclude-regex"
            className="block text-label-sm font-medium text-foreground"
          >
            {t('releaseMonitor.exclude-regex')}
          </label>
          <Input
            id="repo-release-exclude-regex"
            value={draft.version_exclude_regex}
            onChange={(e) =>
              setDraft((prev) => ({ ...prev, version_exclude_regex: e.target.value }))
            }
            placeholder="(alpha|beta|rc|nightly)"
            className="h-control font-mono text-label-sm"
          />
          {validation.excludeError ? (
            <p className="text-caption text-destructive">{validation.excludeError.errorMessage}</p>
          ) : (
            <p className="text-caption text-tertiary">{t('releaseMonitor.exclude-regex-hint')}</p>
          )}
        </div>

        {/* Installed Version & Local Target Binding */}
        <div className="space-y-2.5 rounded-lg border border-subtle bg-sunken/70 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-label-sm font-medium text-foreground">
              <AppWindow className="size-3.5 text-accent-text" />
              {t('localUpdater.section-title')}
            </span>
            {isDesktop && (
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1 px-2 text-caption"
                  onClick={() => void handleOpenAppPicker()}
                >
                  {scanningApps ? (
                    <LoaderCircle className="size-3 animate-spin" />
                  ) : (
                    <AppWindow className="size-3" />
                  )}
                  <span>{t('localUpdater.bind-local-app')}</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1 px-2 text-caption"
                  onClick={() => void handleBrowsePath()}
                >
                  <FolderSearch className="size-3" />
                  <span>{t('localUpdater.select-path')}</span>
                </Button>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Input
              id="repo-release-installed-version"
              aria-label={t('localUpdater.installed-version-label')}
              value={draft.installed_version || ''}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  installed_version: e.target.value,
                  installed_at: e.target.value.trim() ? new Date().toISOString() : '',
                }))
              }
              placeholder={t('localUpdater.installed-version-placeholder')}
              className="h-control flex-1 font-mono text-label-sm"
            />
            {isDesktop && draft.local_target && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={probingVersion}
                onClick={() => void handleProbeVersion()}
                className="h-control gap-1 px-2.5 text-caption"
              >
                <RefreshCw className={`size-3.5 ${probingVersion ? 'animate-spin' : ''}`} />
                <span>{t('localUpdater.refresh-version')}</span>
              </Button>
            )}
          </div>

          {sampleReleases.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-caption text-tertiary">
                {t('localUpdater.quick-pick-label')}
              </span>
              {sampleReleases.slice(0, 4).map((rel) => (
                <button
                  key={rel.id}
                  type="button"
                  onClick={() =>
                    setDraft((prev) => ({
                      ...prev,
                      installed_version: rel.tag_name,
                      installed_at: new Date().toISOString(),
                    }))
                  }
                  className="rounded-xs border border-subtle bg-paper px-1.5 py-0.5 font-mono text-caption text-secondary transition-colors hover:border-accent hover:text-foreground"
                >
                  {rel.tag_name}
                </button>
              ))}
            </div>
          )}

          {isDesktop && effectiveSuggestedApps.length > 0 && (
            <div
              className="space-y-1.5 rounded-md border border-subtle bg-paper p-2.5"
              data-testid="repo-rule-suggested-apps"
            >
              <div className="text-caption font-medium text-foreground">
                {t('localUpdater.suggested-matches-title')}
              </div>
              <div className="space-y-1">
                {effectiveSuggestedApps.map((candidate) => (
                  <div
                    key={getStableLocalAppKey(candidate.app)}
                    className="flex items-center justify-between gap-2 rounded-xs bg-sunken/70 px-2 py-1.5 text-caption"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-medium text-foreground">
                          {candidate.app.display_name}
                        </span>
                        {candidate.app.version && (
                          <span className="shrink-0 font-mono text-tertiary">
                            {candidate.app.version}
                          </span>
                        )}
                        {candidate.confidence !== 'high' && (
                          <span className="shrink-0 rounded-xs bg-fill-hover px-1 py-px text-[10px] text-secondary">
                            {candidate.confidence === 'conflict'
                              ? t('localUpdater.conflict-badge')
                              : t('localUpdater.low-confidence-badge')}
                          </span>
                        )}
                      </div>
                      {candidate.app.install_path && (
                        <div className="truncate font-mono text-[11px] text-tertiary">
                          {candidate.app.install_path}
                        </div>
                      )}
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-6 shrink-0 px-2 text-caption"
                      onClick={() => handleSelectScannedApp(candidate.app)}
                      aria-label={`${t('localUpdater.confirm-bind')}: ${
                        candidate.app.display_name || candidate.repoFullName
                      }`}
                      data-testid="repo-rule-confirm-suggested-app"
                    >
                      {t('localUpdater.confirm-bind')}
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {draft.local_target && (
            <div className="flex items-center justify-between gap-2 rounded-sm border border-subtle bg-paper px-2.5 py-1.5 text-caption">
              <div className="min-w-0">
                <div className="truncate font-medium text-foreground">
                  {draft.local_target.display_name || draft.local_target.install_path}
                </div>
                {draft.local_target.install_path && (
                  <div className="truncate font-mono text-[11px] text-tertiary">
                    {draft.local_target.install_path}
                  </div>
                )}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 px-1.5 text-caption text-tertiary hover:text-destructive"
                onClick={() => setDraft((prev) => ({ ...prev, local_target: null }))}
              >
                {t('localUpdater.unbind-target')}
              </Button>
            </div>
          )}

          {probeFeedback && <p className="text-caption text-secondary">{probeFeedback}</p>}

          {isDesktop && showAppPicker && (
            <div className="space-y-2 rounded-md border border-subtle bg-paper p-2">
              <Input
                value={appFilterQuery}
                onChange={(e) => setAppFilterQuery(e.target.value)}
                placeholder={t('localUpdater.search-apps-placeholder')}
                className="h-8 text-caption"
              />
              <div className="max-h-36 space-y-1 overflow-y-auto">
                {scanningApps ? (
                  <p className="py-2 text-center text-caption text-tertiary">
                    {t('localUpdater.scanning-apps')}
                  </p>
                ) : filteredApps.length === 0 ? (
                  <p className="py-2 text-center text-caption text-tertiary">
                    {t('localUpdater.no-apps-found')}
                  </p>
                ) : (
                  filteredApps.slice(0, 40).map((app) => (
                    <button
                      key={`${app.type}:${app.install_path || app.registry_key || app.display_name}`}
                      type="button"
                      onClick={() => handleSelectScannedApp(app)}
                      className="flex w-full items-center justify-between gap-2 rounded-xs px-2 py-1 text-left text-caption hover:bg-fill-hover"
                    >
                      <span className="truncate font-medium text-foreground">
                        {app.display_name}
                      </span>
                      <span className="shrink-0 font-mono text-tertiary">{app.version || '—'}</span>
                    </button>
                  ))
                )}
              </div>
            </div>
          )}
        </div>

        {/* Collapsible Advanced: Post-download Command Hook */}
        {isDesktop && (
          <div className="rounded-lg border border-subtle bg-sunken/50">
            <button
              type="button"
              onClick={() => setHookSectionOpen((prev) => !prev)}
              className="flex w-full items-center justify-between px-3 py-2 text-left text-label-sm font-medium text-foreground hover:bg-fill-hover/50"
            >
              <span className="inline-flex items-center gap-1.5">
                {hookSectionOpen ? (
                  <ChevronDown className="size-3.5 text-tertiary" />
                ) : (
                  <ChevronRight className="size-3.5 text-tertiary" />
                )}
                <Terminal className="size-3.5 text-secondary" />
                <span>{t('localUpdater.hook-section-title')}</span>
              </span>
              <span className="text-caption text-tertiary">
                {draft.post_download_hook?.enabled
                  ? t('localUpdater.hook-enabled-badge')
                  : t('localUpdater.hook-disabled-badge')}
              </span>
            </button>

            {hookSectionOpen && (
              <div className="space-y-3 border-t border-subtle p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-caption text-secondary">
                    {t('localUpdater.hook-enable-label')}
                  </span>
                  <Switch
                    checked={Boolean(draft.post_download_hook?.enabled)}
                    onCheckedChange={(checked) =>
                      setDraft((prev) => ({
                        ...prev,
                        post_download_hook: {
                          enabled: checked,
                          type: prev.post_download_hook?.type || 'brew',
                          command: prev.post_download_hook?.command || '',
                          auto_sync_version: prev.post_download_hook?.auto_sync_version !== false,
                        },
                      }))
                    }
                    aria-label={t('localUpdater.hook-enable-label')}
                  />
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <Select
                    value={draft.post_download_hook?.type || 'brew'}
                    onValueChange={(value) =>
                      setDraft((prev) => ({
                        ...prev,
                        post_download_hook: {
                          enabled: prev.post_download_hook?.enabled ?? false,
                          type: value as PostDownloadHookType,
                          command: prev.post_download_hook?.command || '',
                          auto_sync_version: prev.post_download_hook?.auto_sync_version !== false,
                        },
                      }))
                    }
                  >
                    <SelectTrigger className="h-control text-caption">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="brew">Homebrew</SelectItem>
                      <SelectItem value="winget">winget</SelectItem>
                      <SelectItem value="scoop">Scoop</SelectItem>
                      <SelectItem value="custom">{t('localUpdater.hook-type-custom')}</SelectItem>
                    </SelectContent>
                  </Select>
                  <Input
                    value={draft.post_download_hook?.command || ''}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        post_download_hook: {
                          enabled: prev.post_download_hook?.enabled ?? false,
                          type: prev.post_download_hook?.type || 'brew',
                          command: e.target.value,
                          auto_sync_version: prev.post_download_hook?.auto_sync_version !== false,
                        },
                      }))
                    }
                    placeholder="brew upgrade ripgrep" // i18n-allow-literal
                    className="col-span-2 h-control font-mono text-caption"
                  />
                </div>
                <p className="text-caption text-tertiary">{t('localUpdater.hook-hint')}</p>
              </div>
            )}
          </div>
        )}

        {/* Live Preview */}
        <div className="space-y-2 rounded-lg border border-subtle bg-sunken p-3">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-label-sm font-medium text-foreground">
              <Funnel className="size-3.5 text-accent-text" />
              {t('releaseMonitor.rule-preview-title')}
            </span>
            <span className="text-caption text-tertiary tabular-nums">
              {t('releaseMonitor.rule-preview-count', {
                matched: previewItems.filter((item) => item.matched).length,
                total: previewItems.length,
              })}
            </span>
          </div>

          {sampleReleases.length === 0 ? (
            <p className="text-caption text-tertiary">{t('releaseMonitor.rule-preview-empty')}</p>
          ) : (
            <div className="max-h-44 space-y-1 overflow-y-auto">
              {previewItems.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2 rounded-sm bg-paper px-2.5 py-1.5 text-caption"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {item.matched ? (
                      <CircleCheck className="size-3.5 shrink-0 text-success" />
                    ) : (
                      <CircleX className="size-3.5 shrink-0 text-tertiary" />
                    )}
                    <span className="truncate font-mono text-foreground">{item.tag_name}</span>
                    {item.prerelease && (
                      <span className="rounded-xs bg-warning-tint px-1 py-px text-[10px] text-warning">
                        pre
                      </span>
                    )}
                  </div>
                  <span className={item.matched ? 'text-success' : 'text-tertiary'}>
                    {item.matched ? t('releaseMonitor.matched') : t('releaseMonitor.filtered-out')}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
};

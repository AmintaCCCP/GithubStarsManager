import React, { useEffect, useMemo, useState } from 'react';
import { CircleCheck, CircleX, Funnel, RotateCcw } from 'lucide-react';
import { useT } from '../i18n/useT';
import { Modal } from './Modal';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import type { Release } from '../types';
import {
  DEFAULT_REPO_RELEASE_RULE,
  type ReleasePrereleaseMode,
  type RepoReleaseRule,
} from '../types/releaseMonitor';
import {
  previewRuleMatches,
  validateRepoReleaseRule,
} from '../features/releases/application/releaseRuleEngine';

export interface RepoReleaseRuleModalProps {
  isOpen: boolean;
  repoFullName: string | null;
  currentRule: RepoReleaseRule | undefined;
  globalIncludePreRelease: boolean;
  sampleReleases: Release[];
  onClose: () => void;
  onSave: (repoFullName: string, rule: RepoReleaseRule) => void;
}

export const RepoReleaseRuleModal: React.FC<RepoReleaseRuleModalProps> = ({
  isOpen,
  repoFullName,
  currentRule,
  globalIncludePreRelease,
  sampleReleases,
  onClose,
  onSave,
}) => {
  const t = useT('releases');
  const [draft, setDraft] = useState<RepoReleaseRule>(DEFAULT_REPO_RELEASE_RULE);

  useEffect(() => {
    if (!isOpen) return;
    setDraft(currentRule ? { ...currentRule } : { ...DEFAULT_REPO_RELEASE_RULE });
  }, [isOpen, currentRule, repoFullName]);

  const validation = useMemo(() => validateRepoReleaseRule(draft), [draft]);

  const previewItems = useMemo(() => {
    if (!validation.valid) return [];
    return previewRuleMatches(sampleReleases.slice(0, 12), globalIncludePreRelease, draft);
  }, [sampleReleases, draft, globalIncludePreRelease, validation.valid]);

  const handleReset = () => {
    setDraft({ ...DEFAULT_REPO_RELEASE_RULE });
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
    draft.version_exclude_regex !== baselineRule.version_exclude_regex;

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

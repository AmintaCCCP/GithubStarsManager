import React, { useEffect, useId, useState } from 'react';
import { Bell, Eye, Link2 } from 'lucide-react';
import { useT } from '../i18n/useT';
import { useAppStore } from '../store/useAppStore';
import type { ReleaseSourceId, Repository } from '../types';
import {
  getReleaseSourceLabel,
  type ResolvedReleaseSourceRepository,
} from '../utils/releaseSources';
import { Modal } from './Modal';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';

interface ReleaseSourceUnsubscribeModalProps {
  isOpen: boolean;
  entry: ResolvedReleaseSourceRepository | null;
  onClose: () => void;
  onCloseAutoFocus?: React.ComponentProps<typeof Modal>['onCloseAutoFocus'];
  onConfirm: (
    repository: Pick<Repository, 'id' | 'full_name'>,
    sourcesToRemove: ReleaseSourceId[],
  ) => Promise<boolean>;
}

const SOURCE_META: Record<
  ReleaseSourceId,
  { Icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>; hintKey: string }
> = {
  'starred-release-subscription': {
    Icon: Bell,
    hintKey: 'releaseSourceUnsubscribeModal.source-starred-hint',
  },
  'watch-custom-release': {
    Icon: Eye,
    hintKey: 'releaseSourceUnsubscribeModal.source-watch-hint',
  },
  'custom-release': {
    Icon: Link2,
    hintKey: 'releaseSourceUnsubscribeModal.source-custom-hint',
  },
};

export const ReleaseSourceUnsubscribeModal: React.FC<ReleaseSourceUnsubscribeModalProps> = ({
  isOpen,
  entry,
  onClose,
  onCloseAutoFocus,
  onConfirm,
}) => {
  const t = useT('releases');
  const language = useAppStore((state) => state.language);
  const checkboxBaseId = useId();
  const [selectedSources, setSelectedSources] = useState<ReleaseSourceId[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (isOpen && entry) {
      setSelectedSources([...entry.sources]);
      setIsSubmitting(false);
    }
  }, [isOpen, entry]);

  if (!entry) return null;

  const isMultiSource = entry.sources.length > 1;
  const activeSelectedCount = isMultiSource ? selectedSources.length : entry.sources.length;

  const toggleSource = (sourceId: ReleaseSourceId, checked: boolean) => {
    setSelectedSources((current) => {
      if (checked) {
        return current.includes(sourceId) ? current : [...current, sourceId];
      }
      return current.filter((id) => id !== sourceId);
    });
  };

  const handleConfirm = async () => {
    if (isSubmitting) return;
    const sourcesToRemove = isMultiSource ? selectedSources : entry.sources;
    if (sourcesToRemove.length === 0) return;
    setIsSubmitting(true);
    try {
      const succeeded = await onConfirm(entry.repository, sourcesToRemove);
      if (succeeded) {
        onClose();
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      closeDisabled={isSubmitting}
      onCloseAutoFocus={onCloseAutoFocus}
      title={t('releaseSourceUnsubscribeModal.title')}
      maxWidth="max-w-md"
    >
      {({ requestClose }) => (
        <div className="space-y-4">
          <div className="rounded-md border border-subtle bg-sunken px-3 py-2">
            <p className="truncate font-mono text-label font-medium text-foreground">
              {entry.repository.full_name}
            </p>
          </div>

          <p className="text-label text-secondary">
            {isMultiSource
              ? t('releaseSourceUnsubscribeModal.description-multiple')
              : t('releaseSourceUnsubscribeModal.description-single')}
          </p>

          <div className="space-y-2">
            {entry.sources.map((sourceId) => {
              const { Icon, hintKey } = SOURCE_META[sourceId];
              const label = getReleaseSourceLabel(sourceId, language);
              const hint = t(hintKey);
              const checkboxId = `${checkboxBaseId}-${sourceId}`;
              const isChecked = selectedSources.includes(sourceId);

              if (isMultiSource) {
                return (
                  <label
                    key={sourceId}
                    htmlFor={checkboxId}
                    className="flex cursor-pointer items-start gap-3 rounded-md border border-subtle bg-raised px-3 py-2.5 transition-colors hover:bg-fill-hover"
                  >
                    <Checkbox
                      id={checkboxId}
                      checked={isChecked}
                      disabled={isSubmitting}
                      onCheckedChange={(checked) => toggleSource(sourceId, checked === true)}
                      className="mt-0.5"
                    />
                    <span className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-sm bg-fill-hover text-secondary">
                      <Icon className="h-3.5 w-3.5" aria-hidden={true} />
                    </span>
                    <span className="min-w-0 flex-1 space-y-0.5">
                      <span className="block text-label font-medium text-foreground">{label}</span>
                      <span className="block text-label-sm text-secondary">{hint}</span>
                    </span>
                  </label>
                );
              }

              return (
                <div
                  key={sourceId}
                  className="flex items-start gap-3 rounded-md border border-subtle bg-raised px-3 py-2.5"
                >
                  <span className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-sm bg-fill-hover text-secondary">
                    <Icon className="h-3.5 w-3.5" aria-hidden={true} />
                  </span>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="text-label font-medium text-foreground">{label}</p>
                    <p className="text-label-sm text-secondary">{hint}</p>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex justify-end gap-2 border-t border-subtle pt-3">
            <Button type="button" variant="ghost" disabled={isSubmitting} onClick={requestClose}>
              {t('subscriptionRepoCard.cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={isSubmitting || activeSelectedCount === 0}
              onClick={() => void handleConfirm()}
            >
              {isSubmitting
                ? t('releaseSourceUnsubscribeModal.confirming')
                : t('releaseSourceUnsubscribeModal.confirm')}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
};

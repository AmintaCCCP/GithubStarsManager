import React from 'react';
import { Sparkles, Square } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useT } from '../i18n/useT';
import { useAppStore } from '../store/useAppStore';
import {
  useVectorIndexingController,
  vectorIndexingJobController,
} from '../hooks/vectorIndexingJobController';
import { NAVIGATE_SETTINGS_TAB_EVENT, PENDING_SETTINGS_TAB_KEY } from '../hooks/useWebHashRouting';

/**
 * Persistent background vector indexing status indicator rendered inside
 * FloatingOverlayDock when indexing continues running while the user navigates
 * away from the Vector Search settings tab.
 */
export const BackgroundVectorIndexingIndicator: React.FC = () => {
  const t = useT('common');
  const { currentView, setCurrentView, vectorIndexingState } = useAppStore(
    useShallow((state) => ({
      currentView: state.currentView,
      setCurrentView: state.setCurrentView,
      vectorIndexingState: state.vectorIndexingState,
    })),
  );
  const { isSettingsPanelMounted } = useVectorIndexingController();

  const isOnVectorSearchTab = currentView === 'settings' && isSettingsPanelMounted;
  if (!vectorIndexingState?.isIndexing || isOnVectorSearchTab) {
    return null;
  }

  const { phase, phaseDone, phaseTotal } = vectorIndexingState;
  const percent = phaseTotal > 0 ? Math.min(100, Math.round((phaseDone / phaseTotal) * 100)) : 0;

  const phaseLabel =
    phase === 'readme'
      ? t('vectorIndexingOverlay.phase-readme')
      : phase === 'embedding'
        ? t('vectorIndexingOverlay.phase-embedding')
        : phase === 'uploading'
          ? t('vectorIndexingOverlay.phase-uploading')
          : t('vectorIndexingOverlay.phase-preparing');

  const statusText =
    phaseTotal > 0
      ? t('vectorIndexingOverlay.status-with-percent', { phase: phaseLabel, percent })
      : phaseLabel;

  const handleAbort = () => {
    vectorIndexingJobController.abortIndexing();
  };

  const handleReturnToVectorSearch = () => {
    try {
      sessionStorage.setItem(PENDING_SETTINGS_TAB_KEY, 'vectorSearch');
    } catch {
      // Ignore storage failures in restricted environments.
    }
    setCurrentView('settings');
    window.dispatchEvent(
      new CustomEvent(NAVIGATE_SETTINGS_TAB_EVENT, { detail: { tab: 'vectorSearch' } }),
    );
  };

  return (
    <div
      data-overlay-item="vector-indexing"
      role="status"
      aria-live="polite"
      className="pointer-events-auto w-96 max-w-full rounded-xl border border-default bg-floating p-3.5 shadow-elev-2"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Sparkles className="size-4 shrink-0 text-accent-solid" aria-hidden="true" />
          <h3 className="truncate text-label font-semibold text-foreground">
            {t('vectorIndexingOverlay.title')}
          </h3>
        </div>
        <span className="shrink-0 font-mono text-label-sm text-tertiary tabular-nums">
          {phaseTotal > 0 ? `${phaseDone} / ${phaseTotal}` : '…'}
        </span>
      </div>

      <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-fill-hover">
        <div
          className="h-full w-full origin-left rounded-full bg-accent-solid transition-transform duration-base ease-out-snappy"
          style={{ transform: `scaleX(${percent / 100})` }}
        />
      </div>

      <p className="mt-2 truncate text-label-sm text-secondary tabular-nums">{statusText}</p>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-subtle pt-2.5">
        <button
          type="button"
          onClick={handleAbort}
          className="inline-flex items-center gap-1 rounded-md border border-default bg-raised px-2 py-1 text-label-sm font-medium text-secondary transition-colors duration-micro hover:border-destructive/40 hover:bg-destructive-tint hover:text-destructive"
        >
          <Square className="size-3 shrink-0" aria-hidden="true" />
          <span>{t('vectorIndexingOverlay.abort')}</span>
        </button>

        <button
          type="button"
          onClick={handleReturnToVectorSearch}
          title={t('vectorIndexingOverlay.return-to-vector-search')}
          className="min-w-0 max-w-full truncate text-label-sm font-medium text-accent-text hover:underline"
        >
          {t('vectorIndexingOverlay.return-to-vector-search')}
        </button>
      </div>
    </div>
  );
};

export default BackgroundVectorIndexingIndicator;
